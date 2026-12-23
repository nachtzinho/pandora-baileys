import { createCipheriv, createDecipheriv } from 'node:crypto';
import { hkdf } from '../shim/crypto.js';
import { TEXT_ENCODER, concatBytes, writeUInt32BE } from '../bytes.js';
import { aesCtr128, hmacSha1 } from './primitives.js';

// Grupo: frame -> SFrame (E2E, chave do remetente) -> RTP -> HBH SRTP (cliente<->relay).
// Constantes do protocolo publico (WACRG/zapo/whatsapp-rust), implementacao propria.

export function normalizeParticipantId(jid) {
    let id = String(jid || '').split('/')[0].trim();
    const at = id.indexOf('@');
    if (at <= 0) return id;
    const user = id.slice(0, at);
    const domain = id.slice(at + 1);
    if (domain === 'lid' && !user.includes(':')) return `${user}:0@lid`;
    return id;
}

export function deriveSframeKey(callKey, participantId) {
    if (!callKey || callKey.length < 32) return null;
    const okm = hkdf(callKey.subarray(16, 32), callKey.subarray(0, 16),
        TEXT_ENCODER.encode('e2e sframe key' + normalizeParticipantId(participantId)), 32);
    return okm.subarray(0, 16);
}

function varint(n) {
    let v = BigInt(n);
    const out = [];
    do {
        let b = Number(v & 0x7fn);
        v >>= 7n;
        if (v) b |= 0x80;
        out.push(b);
    } while (v);
    return new Uint8Array(out);
}
function readVarint(buf, offset) {
    let v = 0n, shift = 0n, i = offset;
    while (i < buf.length) {
        const b = buf[i++];
        v |= BigInt(b & 0x7f) << shift;
        if (!(b & 0x80)) return [v, i];
        shift += 7n;
        if (shift > 63n) break;
    }
    return null;
}

export class SframeContext {
    constructor(callKey, selfId) {
        this.callKey = callKey;
        this.selfId = selfId;
        this.sendKey = deriveSframeKey(callKey, selfId);
        this.counter = 0n;
        this.recvKeys = new Map();
    }
    seal(frame) {
        if (!this.sendKey) return frame;
        const counter = this.counter++;
        const nonce = new Uint8Array(16);
        let c = counter;
        for (let i = 0; i < 8; i++) { nonce[8 + i] = Number(c & 0xffn); c >>= 8n; }
        const cipher = createCipheriv('aes-128-gcm', this.sendKey, nonce, { authTagLength: 16 });
        const ct = concatBytes([cipher.update(frame), cipher.final()]);
        const tag = cipher.getAuthTag();
        const header = concatBytes([varint(counter), varint(0n)]);
        return concatBytes([ct, tag, header, new Uint8Array([header.length + 1])]);
    }
    open(sealed, senderIds) {
        if (!sealed || sealed.length < 18) return null;
        const headerLen = sealed[sealed.length - 1];
        if (headerLen < 2 || headerLen > 20 || headerLen >= sealed.length) return null;
        const headerStart = sealed.length - headerLen;
        const parsed = readVarint(sealed, headerStart);
        if (!parsed) return null;
        const counter = parsed[0];
        const body = sealed.subarray(0, headerStart);
        if (body.length < 17) return null;
        const ct = body.subarray(0, body.length - 16);
        const tag = body.subarray(body.length - 16);
        const nonce = new Uint8Array(16);
        let c = counter;
        for (let i = 0; i < 8; i++) { nonce[8 + i] = Number(c & 0xffn); c >>= 8n; }
        for (const senderId of senderIds || []) {
            const id = normalizeParticipantId(senderId);
            if (!id) continue;
            let key = this.recvKeys.get(id);
            if (!key) { key = deriveSframeKey(this.callKey, id); if (key) this.recvKeys.set(id, key); }
            if (!key) continue;
            try {
                const decipher = createDecipheriv('aes-128-gcm', key, nonce, { authTagLength: 16 });
                decipher.setAuthTag(tag);
                return concatBytes([decipher.update(ct), decipher.final()]);
            } catch {}
        }
        return null;
    }
}

// hbh_key 30B: saltSeed(14) || keySeed(16)
export function deriveHbhMaster(hbhKey, label = 'hbh srtp') {
    if (!hbhKey || hbhKey.length !== 30) return null;
    const saltSeed = hbhKey.subarray(0, 14);
    const keySeed = hbhKey.subarray(14, 30);
    const saltStage = hkdf(saltSeed, new Uint8Array(32), TEXT_ENCODER.encode(`${label} salt`), 32);
    const crypto = hkdf(keySeed, saltStage, TEXT_ENCODER.encode(`${label} key`), 30);
    return { masterKey: crypto.subarray(0, 16), masterSalt: crypto.subarray(16, 30) };
}

function libsrtpPrf(masterKey, masterSalt, label, length) {
    const iv = new Uint8Array(16);
    iv.set(masterSalt.subarray(0, 14), 0);
    iv[7] ^= label;
    return aesCtr128(masterKey, iv, new Uint8Array(length));
}

// AES-ICM libsrtp: contador incrementa so os ultimos 2 bytes.
export function aesIcm128(key, counter0, data) {
    const out = new Uint8Array(data.length);
    const counter = new Uint8Array(counter0);
    for (let off = 0; off < data.length; off += 16) {
        const block = aesCtr128(key, counter, new Uint8Array(16));
        const n = Math.min(16, data.length - off);
        for (let i = 0; i < n; i++) out[off + i] = data[off + i] ^ block[i];
        counter[15] = (counter[15] + 1) & 0xff;
        if (counter[15] === 0) counter[14] = (counter[14] + 1) & 0xff;
    }
    return out;
}

export const HBH_AUTH_TAG_LEN = 10;

export class HbhSrtpContext {
    constructor(hbhKey) {
        const master = deriveHbhMaster(hbhKey, 'hbh srtp');
        this.ok = !!master;
        if (!master) return;
        this.cipherKey = libsrtpPrf(master.masterKey, master.masterSalt, 0x00, 16);
        this.authKey = libsrtpPrf(master.masterKey, master.masterSalt, 0x01, 20);
        this.sessionSalt = libsrtpPrf(master.masterKey, master.masterSalt, 0x02, 14);
        this.sendRoc = new Map();
        this.recvRoc = new Map();
    }
    counter0(ssrc, packetIndex) {
        const nonce = new Uint8Array(16);
        writeUInt32BE(nonce, ssrc >>> 0, 4);
        let v = BigInt(packetIndex) << 16n;
        for (let i = 15; i >= 8; i--) { nonce[i] = Number(v & 0xffn); v >>= 8n; }
        const counter = new Uint8Array(16);
        counter.set(this.sessionSalt.subarray(0, 14), 0);
        for (let i = 0; i < 16; i++) counter[i] ^= nonce[i];
        return counter;
    }
    rocFor(map, ssrc, seq, commit) {
        const st = map.get(ssrc) || { roc: 0, lastSeq: null };
        let roc = st.roc;
        if (st.lastSeq !== null) {
            const diff = seq - st.lastSeq;
            if (diff < -32768) roc = (roc + 1) >>> 0;
            else if (diff > 32768 && roc > 0) roc = roc - 1;
        }
        if (commit) map.set(ssrc, { roc, lastSeq: seq });
        return roc;
    }
    // packet: RTP completo (header claro + payload ja lacrado). Retorna header||ct||tag10.
    protect(packet, headerSize) {
        if (!this.ok || packet.length < headerSize) return packet;
        const seq = (packet[2] << 8) | packet[3];
        const ssrc = ((packet[8] << 24) | (packet[9] << 16) | (packet[10] << 8) | packet[11]) >>> 0;
        const roc = this.rocFor(this.sendRoc, ssrc, seq, true);
        const index = (BigInt(roc) << 16n) | BigInt(seq);
        const ct = aesIcm128(this.cipherKey, this.counter0(ssrc, index), packet.subarray(headerSize));
        const body = concatBytes([packet.subarray(0, headerSize), ct]);
        const rocBuf = new Uint8Array(4);
        writeUInt32BE(rocBuf, roc, 0);
        const tag = hmacSha1(this.authKey, body, rocBuf).subarray(0, HBH_AUTH_TAG_LEN);
        return concatBytes([body, tag]);
    }
    // Retorna payload aberto (ainda lacrado SFrame) ou null se auth falhar.
    unprotect(data, headerSize) {
        if (!this.ok || data.length < headerSize + HBH_AUTH_TAG_LEN) return null;
        const seq = (data[2] << 8) | data[3];
        const ssrc = ((data[8] << 24) | (data[9] << 16) | (data[10] << 8) | data[11]) >>> 0;
        const roc = this.rocFor(this.recvRoc, ssrc, seq, false);
        const body = data.subarray(0, data.length - HBH_AUTH_TAG_LEN);
        const rocBuf = new Uint8Array(4);
        writeUInt32BE(rocBuf, roc, 0);
        const expected = hmacSha1(this.authKey, body, rocBuf).subarray(0, HBH_AUTH_TAG_LEN);
        const received = data.subarray(data.length - HBH_AUTH_TAG_LEN);
        let diff = 0;
        for (let i = 0; i < HBH_AUTH_TAG_LEN; i++) diff |= expected[i] ^ received[i];
        if (diff !== 0) return null;
        this.rocFor(this.recvRoc, ssrc, seq, true);
        const index = (BigInt(roc) << 16n) | BigInt(seq);
        return aesIcm128(this.cipherKey, this.counter0(ssrc, index), body.subarray(headerSize));
    }
}
