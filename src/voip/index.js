import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { VoipClient } from './voipClient.js';
import { CallDirection, CallMediaType, CallState, EndCallReason } from './types.js';
import {
    CallRecorder,
    float32ToPcm16,
    startRecording,
    stopRecording,
    stopAndSendRecording,
    isRecording,
    getRecording,
    getActiveRecordingIds,
    listRecordings,
} from './recorder.js';
import { VoipController, createVoipController } from './controller.js';

const RESOLUTION_PRESETS = {
    '240p': { width: 320, height: 240, frameRate: 20 },
    '360p': { width: 640, height: 360, frameRate: 30 },
    '480p': { width: 854, height: 480, frameRate: 30 },
    '720p': { width: 1280, height: 720, frameRate: 30 },
    '1080p': { width: 1920, height: 1080, frameRate: 30 },
};

function resolveVideoConfig(resolution, sourceDims) {
    if (!resolution) {
        if (!sourceDims?.width || !sourceDims?.height)
            return undefined;
        // Nao ampliar fonte menor: 360p ampliado pra 480p borra e gasta
        // bitrate a toa. Preset pelo lado menor da fonte, teto 480p.
        const shortSide = Math.min(sourceDims.width, sourceDims.height);
        const preset = shortSide <= 240 ? RESOLUTION_PRESETS['240p']
            : shortSide <= 360 ? RESOLUTION_PRESETS['360p']
            : RESOLUTION_PRESETS['480p'];
        return applyOrientation(preset, sourceDims);
    }
    if (typeof resolution === 'object')
        return resolution;
    const key = String(resolution).trim().toLowerCase();
    const preset = RESOLUTION_PRESETS[key];
    if (!preset) {
        const known = Object.keys(RESOLUTION_PRESETS).join(', ');
        throw new Error(`Unknown resolution "${resolution}". Use one of: ${known}, or pass { width, height, frameRate } directly.`);
    }
    return applyOrientation(preset, sourceDims);
}

function applyOrientation(preset, sourceDims) {
    if (!sourceDims?.width || !sourceDims?.height)
        return { ...preset };
    const sourceIsPortrait = sourceDims.height > sourceDims.width;
    const presetIsPortrait = preset.height > preset.width;
    if (sourceIsPortrait === presetIsPortrait)
        return { ...preset };
    return { ...preset, width: preset.height, height: preset.width };
}

const VIDEO_EXTENSIONS = /\.(mp4|mov|webm|mkv|avi|m4v|3gp)(\?|#|$)/i;
const AUDIO_EXTENSIONS = /\.(mp3|ogg|opus|wav|m4a|aac|flac|weba)(\?|#|$)/i;
const IMAGE_EXTENSIONS = /\.(jpg|jpeg|png|webp|bmp)(\?|#|$)/i;

function detectKind(source) {
    if (VIDEO_EXTENSIONS.test(source))
        return 'video';
    if (AUDIO_EXTENSIONS.test(source))
        return 'audio';
    if (IMAGE_EXTENSIONS.test(source))
        return 'image';
    return null;
}

function isUrl(source) {
    return /^https?:\/\//i.test(source);
}

async function downloadToTemp(url, extHint, maxBytes, tmpDirOverride) {
    const response = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok)
        throw new Error(`Download failed: HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared && declared > maxBytes)
        throw new Error(`Download too large: ${declared} bytes (max ${maxBytes})`);
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > maxBytes)
        throw new Error(`Download too large: ${data.length} bytes (max ${maxBytes})`);
    const os = await import('node:os');
    const tmpDir = tmpDirOverride || os.tmpdir();
    if (!fs.existsSync(tmpDir))
        fs.mkdirSync(tmpDir, { recursive: true });
    const filePath = path.join(tmpDir, `voip_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${extHint}`);
    fs.writeFileSync(filePath, data);
    return filePath;
}

async function probeMedia(filePath, ffprobePath) {
    try {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const execFileAsync = promisify(execFile);
        const { stdout } = await execFileAsync(ffprobePath, [
            '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath
        ]);
        const parsed = JSON.parse(stdout);
        const duration = parsed?.format?.duration;
        const durationMs = (!duration || isNaN(duration)) ? null : Math.ceil(parseFloat(duration) * 1000);
        const videoStream = parsed?.streams?.find((s) => s.codec_type === 'video');
        let width = videoStream?.width || null;
        let height = videoStream?.height || null;
        const rotation = getEffectiveRotation(videoStream);
        if (width && height && Math.abs(rotation) % 180 === 90) {
            [width, height] = [height, width];
        }
        return { durationMs, width, height };
    }
    catch {
        return { durationMs: null, width: null, height: null };
    }
}

function getEffectiveRotation(videoStream) {
    const tagRotate = videoStream?.tags?.rotate;
    if (tagRotate !== undefined) {
        const n = parseInt(tagRotate, 10);
        if (!isNaN(n)) return ((n % 360) + 360) % 360;
    }
    const matrixSideData = videoStream?.side_data_list?.find((sd) => sd.rotation !== undefined);
    if (matrixSideData) {
        const n = Math.round(matrixSideData.rotation);
        if (!isNaN(n)) return ((n % 360) + 360) % 360;
    }
    return 0;
}

// Camera simulada: imagem vira video em loop (zoom leve) pra tocar na call.
async function imageToLoopVideo(imagePath, tmpDir) {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const os = await import('node:os');
    const dir = tmpDir || os.tmpdir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, `voip_cam_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`);
    await promisify(execFile)('ffmpeg', ['-y', '-v', 'error', '-loop', '1', '-i', imagePath,
        '-vf', "scale=854:480:force_original_aspect_ratio=decrease,pad=854:480:(ow-iw)/2:(oh-ih)/2,zoompan=z=min(zoom+0.0008\\,1.12):d=300:s=854x480:fps=30,format=yuv420p",
        '-t', '10', '-c:v', 'libx264', '-preset', 'veryfast', '-an', out], { timeout: 60_000 });
    return out;
}
export async function prepareVideoSource(source, opts = {}) {
    const item = Buffer.isBuffer(source) ? { video: source } : source;
    if (item && typeof item === 'object' && Buffer.isBuffer(item.video || item.image)) {
        const os = await import('node:os');
        const dir = opts.tmpDir || os.tmpdir();
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const ext = item.image ? '.jpg' : '.mp4';
        const file = path.join(dir, `voip_src_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
        fs.writeFileSync(file, item.video || item.image);
        return normalizeItem(item.image ? { image: file } : { video: file }, opts.ffprobePath || 'ffprobe', opts.tmpDir);
    }
    return normalizeItem(item, opts.ffprobePath || 'ffprobe', opts.tmpDir);
}
async function normalizeItem(item, ffprobePath, tmpDir) {
    let kind;
    let rawSource;
    let autoAdvance = false;
    if (typeof item === 'string') {
        rawSource = item;
        kind = detectKind(item) ?? 'audio';
    }
    else if (item && typeof item === 'object') {
        autoAdvance = !!item.autoAdvance;
        if (item.video) {
            rawSource = item.video;
            kind = 'video';
        }
        else if (item.audio) {
            rawSource = item.audio;
            kind = 'audio';
        }
        else if (item.image) {
            rawSource = item.image;
            kind = 'image';
        }
        else {
            throw new Error('Playlist item must be a string, or an object with a "video", "audio" or "image" key.');
        }
    }
    else {
        throw new Error('Playlist item must be a string or an object.');
    }
    let source = rawSource;
    let isTemp = false;
    if (isUrl(rawSource)) {
        const extHint = kind === 'video' ? '.mp4' : kind === 'image' ? '.jpg' : '.audio';
        const maxBytes = kind === 'video' ? 50 * 1024 * 1024 : 20 * 1024 * 1024;
        source = await downloadToTemp(rawSource, extHint, maxBytes, tmpDir);
        isTemp = true;
    }
    else if (!fs.existsSync(rawSource)) {
        throw new Error(`Media file not found: ${rawSource}`);
    }
    let fromImage = false;
    if (kind === 'image') {
        source = await imageToLoopVideo(source, tmpDir);
        kind = 'video';
        fromImage = true;
        isTemp = true;
    }
    const probed = await probeMedia(source, ffprobePath);
    const durationMs = probed.durationMs ?? undefined;
    const result = { kind, source, isTemp, durationMs: fromImage ? undefined : durationMs, autoAdvance, fromImage };
    if (kind === 'video' && probed.width && probed.height) {
        result.sourceWidth = probed.width;
        result.sourceHeight = probed.height;
    }
    return result;
}

class VoipCall extends EventEmitter {
    #activeCall = null;
    #coordinator = null;
    #items;
    #index = -1;
    #ended = false;
    #onRelease;
    #autoEndCall;
    #loop;
    #onItemAdvance;
    #target;
    #autoDowngrade;
    #startVideoOnFirst;
    #videoDown = false;
    #manualVideo = null;
    #silenced = false;
    #connected = false;
    #participants = 0;
    #lastActivityAt = Date.now();
    #currentItem = null;
    #itemEndsAt = 0;
    _itemTimer = null;
    constructor(items, onRelease, opts = {}) {
        super();
        // Nunca derrubar o processo: 'error' sem listener lanca no EventEmitter.
        this.lastError = null;
        this.on('error', (err) => { this.lastError = err; });
        this.#items = items;
        this.#onRelease = onRelease;
        this.#autoEndCall = opts.autoEndCall === undefined ? true : !!opts.autoEndCall;
        this.#loop = !!opts.loop;
        this.#onItemAdvance = opts.onItemAdvance;
        this.#target = opts.target ?? null;
        this.#autoDowngrade = opts.autoDowngrade === undefined ? true : !!opts.autoDowngrade;
        this.#startVideoOnFirst = !!opts.startVideoOnFirst;
    }
    async _attach(activeCall) {
        this.#activeCall = activeCall;
        this.#coordinator = activeCall.coordinator;
        activeCall.on('ringing', () => { if (String(this.#target || '').endsWith('@g.us')) this.touch(); this.emit('ringing'); });
        activeCall.on('state', (s) => { this.#participants = Math.max(this.#participants, s?.participants || 0); if (s?.isActive || s?.offerAckAt) this.touch(); this.emit('state', s); });
        activeCall.on('participant_joined', (p) => { this.#participants = Math.max(this.#participants, p?.count || 1); this.touch(); this.emit('participant_joined', p); });
        activeCall.on('offer_ack', (ack) => { this.touch(); this.emit('offer_ack', ack); });
        activeCall.on('connected', () => {
            this.#connected = true;
            this.#participants = Math.max(this.#participants, 1);
            this.touch();
            this.emit('connected');
            this._advance().catch((err) => this.emit('error', err));
        });
        activeCall.on('ended', (reason) => this._finish(reason));
        activeCall.on('error', (err) => this.emit('error', err));
        activeCall.on('peer_video', (change) => {
            this._onPeerVideo(change).catch((err) => this.emit('error', err));
        });
        if (activeCall.ended) {
            this._finish('ended');
            return;
        }
        if (activeCall.connected) {
            this.emit('connected');
            this._advance().catch((err) => this.emit('error', err));
        }
        for (const ev of ['peer_mute', 'hand_raise', 'reaction', 'screen_share', 'peer_video', 'inbound_audio', 'inbound_video', 'audio_finished']) {
            activeCall.on(ev, (...args) => { this.touch(); this.emit(ev, ...args); });
        }
    }
    get callId() {
        return this.#activeCall?.callId ?? null;
    }
    get target() {
        return this.#target;
    }
    get connected() { return this.#connected || !!this.#activeCall?.connected; }
    get ended() { return this.#ended; }
    get participants() { return Math.max(this.#participants, this.#activeCall?.participants || 0); }
    get confirmed() { return !!this.#activeCall?.confirmed; }
    diagnostics() { return this.#activeCall?.diagnostics?.() || null; }
    get lastActivityAt() { return this.#lastActivityAt; }
    get currentItem() { return this.#currentItem; }
    get itemEndsAt() { return this.#itemEndsAt; }
    touch() { this.#lastActivityAt = Date.now(); }
    mute(value = true) {
        return this.#activeCall?.setMute(value);
    }
    raiseHand(value = true) {
        return this.#activeCall?.raiseHand(value);
    }
    shareScreen(value = true) {
        return this.#activeCall?.shareScreen(value);
    }
    react(emoji) {
        return this.#activeCall?.react(emoji) ?? false;
    }
    async upgradeToVideo() {
        await this.#activeCall?.upgradeToVideo();
        this.#videoDown = false;
    }
    get isVideoDowngraded() {
        return this.#videoDown;
    }
    get isVideo() {
        return !!this.#manualVideo || (this.#items[this.#index]?.kind === 'video' && !this.#videoDown);
    }
    // Toca video (arquivo, URL, Buffer ou imagem=camera simulada) na call ativa.
    async playVideo(source, opts = {}) {
        const callId = this.#activeCall?.callId;
        if (!callId || this.#ended) throw new Error('playVideo: nenhuma call ativa.');
        const item = await prepareVideoSource(source, opts);
        if (item.kind !== 'video') throw new Error('playVideo: fonte nao e video nem imagem.');
        await this.#coordinator.loadVideo(callId, item.source);
        if (!item.fromImage && opts.withAudio !== false) {
            try { await this.#coordinator.loadAudio(callId, item.source); } catch { /* video sem audio */ }
        }
        await this.#coordinator.startVideoMidCall(callId);
        this.#videoDown = false;
        this.#manualVideo = item;
        this.touch();
        this.emit('video_started', { source: item.source, fromImage: !!item.fromImage });
        return item;
    }
    mediaControls() {
        const callId = this.#activeCall?.callId;
        return callId ? this.#coordinator.mediaControls(callId) : null;
    }
    get positionSec() {
        const c = this.mediaControls();
        return c ? Math.max(c.audio.positionSec || 0, c.video.positionSec || 0) : 0;
    }
    seek(sec) {
        const callId = this.#activeCall?.callId;
        if (!callId || this.#ended) throw new Error('seek: nenhuma call ativa.');
        const result = this.#coordinator.seekMedia(callId, sec);
        if (!result) throw new Error('seek: midia atual nao aceita seek.');
        // Timer do item acompanha o seek pra nao avancar na hora errada.
        const current = this.#currentItem;
        if (current?.durationMs && this._itemTimer) {
            clearTimeout(this._itemTimer);
            const remaining = Math.max(1000, current.durationMs - result.positionSec * 1000);
            this.#itemEndsAt = Date.now() + remaining;
            this._itemTimer = setTimeout(() => {
                this._advance().catch((err) => this.emit('error', err));
            }, remaining);
        }
        this.touch();
        this.emit('seek', result);
        return result;
    }
    setVideoQuality(tier) {
        const callId = this.#activeCall?.callId;
        if (!callId || this.#ended) throw new Error('setVideoQuality: nenhuma call ativa.');
        const result = this.#coordinator.setVideoQuality(callId, tier);
        if (!result) throw new Error('setVideoQuality: tier invalido (0-3 ou auto).');
        this.emit('video_quality', result);
        return result;
    }
    setVideoBitrate(kbps) {
        const callId = this.#activeCall?.callId;
        if (!callId || this.#ended) throw new Error('setVideoBitrate: nenhuma call ativa.');
        const result = this.#coordinator.setVideoBitrate(callId, kbps);
        if (!result) throw new Error('setVideoBitrate: bitrate invalido (100-2000 ou auto).');
        this.emit('video_bitrate', result);
        return result;
    }
    reconnectMedia() {
        const callId = this.#activeCall?.callId;
        if (!callId || this.#ended) throw new Error('reconnectMedia: nenhuma call ativa.');
        const result = this.#coordinator.reconnectMedia(callId);
        if (!result) throw new Error('reconnectMedia: sem video ativo pra reconectar.');
        this.touch();
        this.emit('media_reconnected', result);
        return result;
    }
    async stopVideo() {
        const callId = this.#activeCall?.callId;
        if (!callId) return false;
        await this.#coordinator.stopVideoMidCall(callId, { keepSource: true });
        this.#videoDown = true;
        this.#manualVideo = null;
        this.emit('video_stopped');
        return true;
    }
    async _onPeerVideo(change) {
        if (!this.#autoDowngrade || this.#ended || this.#silenced || this.#videoDown)
            return;
        if (change?.direction !== 'inbound' || change.active || !change.allOff)
            return;
        const current = this.#items[this.#index];
        if (current?.kind !== 'video')
            return;
        const callId = this.#activeCall?.callId;
        if (!callId)
            return;
        this.#videoDown = true;
        try {
            await this.#coordinator.stopVideoMidCall(callId, { keepSource: true });
            this.emit('downgraded');
        }
        catch (err) {
            this.#videoDown = false;
            throw new Error(`Failed to downgrade call to audio: ${err?.message || err}`);
        }
    }

    async _advance() {
        if (this.#silenced)
            return;
        const previous = this.#items[this.#index] ?? null;
        this.#index += 1;
        let next = this.#items[this.#index];
        if (!next) {
            if (this.#loop && this.#items.length > 0) {
                this.emit('playlist_looped');
                this.#index = 0;
                next = this.#items[0];
            }
            else {
                this.#currentItem = null;
                this.#itemEndsAt = 0;
                this.emit('playlist_ended');
                if (this.#autoEndCall) {
                    this.end().catch((err) => this.emit('error', err));
                }
                return;
            }
        }
        const isFirst = previous === null && this.#index === 0;
        if (isFirst && next.kind === 'video' && this.#startVideoOnFirst) {
            try {
                await this.#coordinator.startVideoMidCall(this.#activeCall.callId);
            }
            catch (err) {
                this.emit('error', new Error(`Failed to start video: ${err?.message || err}`));
            }
        }
        if (!isFirst) {
            const callId = this.#activeCall.callId;
            const videoRunning = previous?.kind === 'video' && !this.#videoDown;
            try {
                if (next.kind === 'video') {
                    if (previous && previous.kind === 'video') {
                        await this.#coordinator.swapVideoSource(callId, next.source);
                    }
                    else {
                        await this.#coordinator.loadVideo(callId, next.source);
                    }
                    await this.#coordinator.loadAudio(callId, next.source);
                    if (!videoRunning) {
                        await this.#coordinator.startVideoMidCall(callId);
                    }
                }
                else {
                    await this.#coordinator.loadAudio(callId, next.source);
                    if (videoRunning) {
                        await this.#coordinator.stopVideoMidCall(callId, { keepSource: true });
                    }
                }
                this.#videoDown = false;
            }
            catch (err) {
                this.emit('error', new Error(`Failed to advance to playlist item ${this.#index} (${next.kind} "${next.source}"): ${err?.message || err}`));
            }
            finally {
                if (!this.#loop) {
                    this._cleanupItem(previous);
                }
            }
        }
        this.#currentItem = next;
        this.#itemEndsAt = next.durationMs ? Date.now() + next.durationMs : 0;
        this.touch();
        this.emit('item', { index: this.#index, kind: next.kind, source: next.source });
        this.#onItemAdvance?.(next);
        if ((next.kind !== 'video' || next.autoAdvance) && next.durationMs) {
            this._itemTimer = setTimeout(() => {
                this._advance().catch((err) => this.emit('error', err));
            }, next.durationMs);
        }
    }
    _cleanupItem(item) {
        if (item?.isTemp && fs.existsSync(item.source)) {
            fs.unlink(item.source, () => { });
        }
    }
    _finish(reason) {
        if (this.#ended)
            return;
        this.#ended = true;
        if (this._itemTimer)
            clearTimeout(this._itemTimer);
        for (const item of this.#items)
            this._cleanupItem(item);
        this.#onRelease();
        this.emit('ended', reason);
    }

    async hangup() {
        if (this.#ended)
            return;
        await this.#activeCall?.end();
    }

    async silent(value) {
        if (this.#ended)
            return this.#silenced;
        const next = value === undefined ? !this.#silenced : !!value;
        if (next === this.#silenced)
            return this.#silenced;
        this.#silenced = next;
        const callId = this.#activeCall?.callId;
        if (!callId)
            return this.#silenced;
        const current = this.#items[this.#index];
        try {
            if (next) {
                await this.#coordinator.setMute(callId, true);
                if (current?.kind === 'video' && !this.#videoDown) {
                    await this.#coordinator.stopVideoMidCall(callId, { keepSource: true });
                    this.#videoDown = true;
                }
                if (this._itemTimer) {
                    clearTimeout(this._itemTimer);
                    this._itemTimer = null;
                }
            }
            else {
                await this.#coordinator.setMute(callId, false);
                if (current?.kind === 'video') {
                    await this.#coordinator.startVideoMidCall(callId);
                    this.#videoDown = false;
                }

            }
            this.emit('silent', this.#silenced);
        }
        catch (err) {
            this.#silenced = !next;
            this.emit('error', new Error(`Failed to ${next ? 'silence' : 'resume'} call: ${err?.message || err}`));
        }
        return this.#silenced;
    }
    get isSilenced() {
        return this.#silenced;
    }

    record(options = {}) {
        return startRecording(this, options);
    }

    stopRecording() {
        return this.callId ? stopRecording(this.callId) : Promise.resolve(null);
    }

    stopAndSendRecording(options = {}) {
        return this.callId ? stopAndSendRecording(this.callId, options) : Promise.resolve(null);
    }

    get isRecording() {
        return this.callId ? isRecording(this.callId) : false;
    }

    async end() {
        return this.hangup();
    }
}

export default class Voip {
    #conn;
    #client = null;
    #clientForConn = null;
    #calls = new Set();
    #pending = 0;
    #maxConcurrentCalls;
    #ffprobePath;
    #tmpDir;
    #voipLogLevel;
    constructor(conn, opts = {}) {
        this.#conn = conn;
        this.#ffprobePath = opts.ffprobePath || 'ffprobe';
        this.#voipLogLevel = opts.voipLogLevel ?? 'warn';
        this.#maxConcurrentCalls = opts.maxConcurrentCalls ?? 1;
        if (!Number.isSafeInteger(this.#maxConcurrentCalls) || this.#maxConcurrentCalls < 1)
            throw new Error('maxConcurrentCalls must be a positive integer.');
        this.#tmpDir = opts.tmpDir;
    }
    #getClient() {
        if (this.#client && this.#clientForConn === this.#conn)
            return this.#client;
        this.#client = new VoipClient({
            existingSocket: this.#conn,
            voipLogLevel: this.#voipLogLevel,
            maxConcurrentCalls: this.#maxConcurrentCalls
        });
        this.#clientForConn = this.#conn;
        return this.#client;
    }
    get calls() {
        return [...this.#calls];
    }
    get maxConcurrentCalls() {
        return this.#maxConcurrentCalls;
    }

    #assertCapacity() {
        if (this.#calls.size + this.#pending >= this.#maxConcurrentCalls)
            throw new Error(`Maximum concurrent calls reached (${this.#maxConcurrentCalls}), wait for a call to end.`);
    }
    async call(jid, media, resolution, options = {}) {
        this.#assertCapacity();
        const raw = String(jid || '').trim();
        const targetJid = raw.includes('@') ? raw : raw.replace(/\D/g, '');
        if (!targetJid)
            throw new Error('Invalid phone number / jid.');
        return this.#launch(targetJid, media, resolution, options, (client, first, videoConfig) => client.call(targetJid, {
            audioSource: first.source,
            isVideo: first.kind === 'video',
            ...(first.kind === 'video' ? { videoSource: first.source } : {}),
            durationMs: 0,
            videoConfig,
            ackTimeoutMs: options.ackTimeoutMs,
        }));
    }
    async callGroup(groupJid, participants, media, resolution, options = {}) {
        this.#assertCapacity();
        const list = [...new Set((Array.isArray(participants) ? participants : [participants]).filter(Boolean))];
        if (!groupJid || !list.length)
            throw new Error('callGroup needs groupJid and at least one participant.');
        return this.#launch(groupJid, media, resolution, options, (client, first, videoConfig) => client.callGroup(groupJid, list, {
            audioSource: first.source,
            isVideo: first.kind === 'video',
            ...(first.kind === 'video' ? { videoSource: first.source } : {}),
            durationMs: 0,
            videoConfig,
            ackTimeoutMs: options.ackTimeoutMs,
        }));
    }
    async accept(callId, media, resolution, options = {}) {
        await this.listen();
        this.#assertCapacity();
        const info = this.coordinator.getCall(callId);
        if (!info)
            throw new Error(`Unknown call ${callId}.`);
        if (!info.canAccept)
            throw new Error(`Call ${callId} cannot be accepted right now.`);
        const callIsVideo = info.mediaType === CallMediaType.Video;
        return this.#launch(info.peerJid, media, resolution, { ...options, startVideoOnFirst: !callIsVideo }, (client, first) => client.answer(callId, {
            audioSource: first.source,
            videoSource: first.kind === 'video' ? first.source : undefined,
            durationMs: 0,
        }));
    }
    async reject(callId, reason) {
        await this.listen();
        return this.coordinator.rejectCall(callId, reason);
    }
    get incoming() {
        return (this.coordinator?.getCalls() ?? []).filter((info) => info.direction === CallDirection.Incoming && info.isRinging);
    }
    onIncoming(listener) {
        const coordinator = this.#requireCoordinator();
        const wrapped = (info) => listener({
            callId: info.callId,
            jid: info.peerJid,
            creator: info.callCreator,
            isVideo: info.mediaType === CallMediaType.Video,
            canAccept: info.canAccept,
            info,
        });
        coordinator.on('call_incoming', wrapped);
        return () => coordinator.off('call_incoming', wrapped);
    }
    async #launch(targetJid, media, resolution, options, begin) {
        this.#pending++;
        let reserved = true;
        const releaseReservation = () => {
            if (!reserved)
                return;
            reserved = false;
            this.#pending--;
        };
        const items = [];
        const cleanupItems = () => {
            for (const item of items) {
                if (item?.isTemp && fs.existsSync(item.source))
                    fs.unlink(item.source, () => { });
            }
        };
        try {
            const rawItems = Array.isArray(media) ? media : [media ?? 'silence'];
            for (const raw of rawItems) {
                if (raw === 'silence' || raw == null) {
                    items.push({ kind: 'audio', source: 'silence', isTemp: false });
                    continue;
                }
                items.push(await normalizeItem(raw, this.#ffprobePath, this.#tmpDir));
            }
            const first = items[0];
            const videoConfig = resolveVideoConfig(resolution, { width: first.sourceWidth, height: first.sourceHeight });
            const client = this.#getClient();
            await client.connect();
            const idleTimeoutMs = options.idleTimeoutMs ?? options.safetyTimeoutMs ?? 105_000;
            const keepAlive = options.keepAlive ?? (String(targetJid).endsWith('@g.us') && options.autoEndCall === false);
            let watchdog = null;
            let lastRenewEmit = 0;
            const stopWatchdog = () => { if (watchdog) clearInterval(watchdog); watchdog = null; };
            const startWatchdog = () => {
                if (!idleTimeoutMs || idleTimeoutMs <= 0) return;
                const checkMs = Math.max(250, Math.min(15_000, Math.floor(idleTimeoutMs / 4)));
                watchdog = setInterval(() => {
                    if (call.ended) { stopWatchdog(); return; }
                    const now = Date.now();
                    const itemPlaying = !!call.currentItem && (!call.itemEndsAt || now < call.itemEndsAt + 60_000);
                    const alive = keepAlive || call.connected || call.participants > 0 || itemPlaying || (now - call.lastActivityAt < idleTimeoutMs);
                    if (alive) {
                        if (now - lastRenewEmit >= 60_000) {
                            lastRenewEmit = now;
                            call.emit('safety_renewed', { keepAlive, connected: call.connected, participants: call.participants, itemPlaying });
                        }
                        return;
                    }
                    stopWatchdog();
                    call.emit('error', new Error('Safety timeout — call idle with no participant, music or activity.'));
                    try { call.hangup()?.catch?.(() => {}); } catch {}
                    call._finish('safety-timeout');
                    this.#calls.delete(call);
                }, checkMs);
                watchdog.unref?.();
            };
            const call = new VoipCall(items, () => {
                stopWatchdog();
                this.#calls.delete(call);
            }, {
                autoEndCall: options.autoEndCall,
                loop: options.loop,
                autoDowngrade: options.autoDowngrade,
                startVideoOnFirst: options.startVideoOnFirst,
                target: targetJid,
                onItemAdvance: () => call.touch(),
            });
            this.#calls.add(call);
            releaseReservation();
            startWatchdog();
            let activeCall;
            try {
                activeCall = await begin(client, first, videoConfig);
            }
            catch (err) {
                stopWatchdog();
                call._finish('failed');
                throw err;
            }
            await call._attach(activeCall);
            return call;
        }
        catch (err) {
            cleanupItems();
            throw err;
        }
        finally {
            releaseReservation();
        }
    }

    async callMany(targets, media, resolution, options = {}) {
        const seen = new Set();
        const list = [];
        for (const target of Array.isArray(targets) ? targets : [targets]) {
            const key = String(target ?? '').replace(/\D/g, '') || String(target ?? '');
            if (seen.has(key))
                continue;
            seen.add(key);
            list.push(target);
        }
        if (!list.length)
            throw new Error('callMany needs at least one target.');
        await this.listen();
        const settled = await Promise.allSettled(list.map((jid) => this.call(jid, media, resolution, options)));
        return settled.map((result, index) => result.status === 'fulfilled'
            ? { jid: list[index], call: result.value }
            : { jid: list[index], error: result.reason });
    }

    async listen() {
        await this.#getClient().connect();
        return this;
    }
    get coordinator() {
        return this.#client?.coordinator ?? null;
    }
    on(event, listener) {
        if (!this.coordinator)
            throw new Error('Call listen() before subscribing to voip events.');
        this.coordinator.on(event, listener);
        return this;
    }
    off(event, listener) {
        this.coordinator?.off(event, listener);
        return this;
    }
    async acceptCall(callId) {
        return this.#requireCoordinator().acceptCall(callId);
    }
    async rejectCall(callId, reason) {
        return this.#requireCoordinator().rejectCall(callId, reason);
    }
    async hangup(callId) {
        return this.#requireCoordinator().endCall(callId);
    }
    setMuted(callId, muted = true) {
        return this.#requireCoordinator().setMute(callId, !!muted);
    }
    async setHandRaised(callId, raised = true) {
        return this.#requireCoordinator().setHandRaised(callId, !!raised);
    }
    async setVideoEnabled(callId, enabled = true) {
        const c = this.#requireCoordinator();
        return enabled ? c.startVideoMidCall(callId) : c.stopVideoMidCall(callId, { keepSource: true });
    }
    async setScreenShare(callId, sharing = true) {
        return this.#requireCoordinator().setScreenShare(callId, !!sharing);
    }
    sendReaction(callId, emoji) {
        return this.#requireCoordinator().sendReaction(callId, emoji);
    }
    async loadAudio(callId, source) {
        return this.#requireCoordinator().loadAudio(callId, source);
    }
    async loadVideo(callId, source) {
        return this.#requireCoordinator().loadVideo(callId, source);
    }
    startRecording(callId, options = {}) {
        const call = [...this.#calls].find((c) => c.callId === callId);
        if (!call) throw new Error(`Active call ${callId} not found.`);
        return startRecording(call, { sock: this.#conn, ...options });
    }
    stopRecording(callId) {
        return stopRecording(callId);
    }
    stopAndSendRecording(callId, options = {}) {
        return stopAndSendRecording(callId, { sock: this.#conn, ...options });
    }
    listRecordings(dir = './recordings', limit = 10) {
        return listRecordings(dir, limit);
    }
    createController(options = {}) {
        return createVoipController(this, { sock: this.#conn, ...options });
    }
    getActiveCalls() {
        return this.calls;
    }
    #requireCoordinator() {
        if (!this.coordinator)
            throw new Error('Call listen() first.');
        return this.coordinator;
    }
    async end(force = false) {
        if (force) {
            this.#calls.clear();
            return;
        }
        await Promise.all([...this.#calls].map((call) => call.hangup()));
    }
}

export {
    Voip,
    VoipCall,
    VoipClient,
    CallRecorder,
    VoipController,
    createVoipController,
    float32ToPcm16,
    startRecording,
    stopRecording,
    stopAndSendRecording,
    isRecording,
    getRecording,
    getActiveRecordingIds,
    listRecordings,
    CallDirection,
    CallMediaType,
    CallState,
    EndCallReason,
};
