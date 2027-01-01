import { toUserJid } from '../shim/protocol.js';
import { getFirstNodeChild, getNodeChildrenByTag } from '../shim/transport.js';
import { toError, uint8TimingSafeEqual } from '../shim/util.js';
import { concatBytes, EMPTY_BYTES, readUInt32BE, toArrayBuffer } from '../bytes.js';
import { derivePerJidSrtpKey, generateCallKey } from '../crypto/encryption.js';
import { SrtpSession } from '../crypto/srtp.js';
import { HbhSrtpContext, SframeContext } from '../crypto/group-media.js';
import { SrtcpSendContext } from '../crypto/rtcp.js';
import { generateSecureSsrc } from '../crypto/ssrc.js';
import { WaAppDataStream } from '../app-data/WaAppDataStream.js';
import { buildScreenShareStanza, parseScreenShareNode, WA_SCREEN_SHARE_STATE } from '../signaling/screen-share.js';
import { MLowCodec } from '../media/mlow-codec.js';
import { RtpSession, RtpPacket, RtpHeader, VideoRtpStream, VideoMediaFrameInfo, videoRtpDurationSamples } from '../media/rtp.js';
import { auHasIDR, buildAccessUnitPayload, packageH264NALU, packetizeWhatsAppVideoAU, H264AccessUnitAssembler, splitAnnexB, DROP_NAL_TYPES } from '../media/h264.js';
import { buildSenderReportWithSdes, generateWhatsappRtcpCname } from '../media/rtcp.js';
import { WaAudioEngine } from '../media/WaAudioEngine.js';
import { WaVideoEngine } from '../media/WaVideoEngine.js';
import { parseRelayFromAck } from '../relay/relay-ack.js';
import { isRtpPacket, isStunPacket } from '../relay/stun.js';
import { deriveWasmRelayStreamSsrcs } from '../crypto/ssrc.js';
import { WaManualRelay } from '../relay/WaManualRelay.js';
import { buildAcceptReceiptStanza, buildEncRekeyReceiptStanza, buildEncRekeyStanza, buildHeartbeatStanza, buildAcceptStanza, buildMuteV2Stanza, buildPreacceptStanza, buildRaiseHandStanza, buildRejectStanza, buildRelaylatencyForwardStanza, buildRelayLatencyStanza, buildTerminateStanza, buildTransportStanza, buildVideoStateStanza, decryptCallKey, extractNodeInfo, extractRelayEndpoints, needsDecryption, parseMuteV2, parseRaiseHandState, VideoDecAccept, VideoDecRequest, VideoState } from '../signaling/signaling.js';
import { CallDirection, CallMediaType, CallState, EndCallReason, PayloadType, SRTP_AUTH_TAG_LEN, SRTP_RECV_AUTH_TAG_LEN, SRTP_SEND_AUTH_TAG_LEN } from '../types.js';


export class WaCallMediaSession {
    info;
    deps;
    logger;
    delegate;
    rtpSession = null;
    srtpSession = null;
    opusCodec = null;
    sctpRelay;
    audioEngine;
    initialTransportSent = false;
    outgoingPreacceptSent = false;
    selfSsrc = 0;
    selfSsrcJid = '';
    peerSsrcs = [];
    firstPacketSent = false;
    acceptedByJid = null;
    debeEnabled = true;
    audioSendCount = 0;
    audioDropCount = 0;
    realAudioSendCount = 0;
    static EMPTY_BYTES = EMPTY_BYTES;
    encodeBufferA = null;
    encodeBufferB = null;
    encodeBuffer = null;
    encodeBufferPos = 0;
    authPaddingBuffer = null;
    audioRecvCount = 0;
    recvRealCount = 0;
    recvDtxCount = 0;
    srtpErrorCount = 0;
    relayPacketCount = 0;
    stunResponseCount = 0;
    selfEchoCount = 0;
    lastRecvSeq = -1;
    recvSeqGaps = 0;
    lastCapturedAtMs = undefined;
    qLog = { n: 0, tiny: 0, sent: 0, octets: 0, retx: 0, rx: 0, plc: 0, late: 0, fec: 0, errors: 0 };
    actualPeerSsrc = null;
    ssrcResubscribed = false;

    videoSsrc = 0;
    videoRtpStream = null;
    videoSrtpSession = null;
    videoEngine;
    videoSendCount = 0;
    videoKeyframeRequired = false;
    videoFlushSeen = 0;
    videoIdrSendCount = 0;
    videoDropCount = 0;

    audioRtcpSession = null;
    videoRtcpSession = null;
    audioRtcpCname = null;
    videoRtcpCname = null;
    audioOctetsSent = 0;
    videoOctetsSent = 0;
    rtcpTimer = null;
    mediaStartedAtMs = null;
    mediaFlowStarted = false;

    peerVideoUpgradePending = false;
    peerVideoActive = false;
    peerVideoJids = new Set();
    videoAssembler = null;
    appDataStream = null;
    appDataSrtpSession = null;
    peerAppDataSsrcs = new Set();
    groupHeartbeatTimer = null;
    mediaStartTimer = null;
    lastRekeyTx = null;
    groupRelayLatencySentTo = new Set();
    groupKeyDeliveredTo = new Set();
    groupJoinedDevices = new Set();
    groupRosterStates = [];
    groupRekeyTx = null;
    groupRelayLatencyAt = 0;
    groupTransportAt = 0;
    groupKeyReceived = false;
    groupRekeyAnnounced = false;
    groupInitialRekeyTimer = null;
    groupKeyEpoch = -1;
    srtpSendJid = '';
    srtpRecvJid = '';
    inboundRtpCount = 0;
    inboundFirstPt = -1;
    groupVideoAnnounced = false;
    hbhCtx = null;
    sframeCtx = null;
    hbhTxCount = 0;
    hbhRxOk = 0;
    hbhRxFail = 0;
    sframeRxOk = 0;
    initGroupMedia() {
        if (!this.info.groupJid) return;
        const hbhKey = this.info.relayData?.hbhKey;
        if (hbhKey && !this.hbhCtx) { const ctx = new HbhSrtpContext(hbhKey); if (ctx.ok) this.hbhCtx = ctx; }
        const callKey = this.info.encryptionKey;
        if (callKey && this.srtpSendJid) {
            if (!this.sframeCtx || this.sframeCtx.callKey !== callKey || this.sframeCtx.selfId !== this.srtpSendJid)
                this.sframeCtx = new SframeContext(callKey, this.srtpSendJid);
        }
    }
    groupMediaReady() { this.initGroupMedia(); return !!(this.info.groupJid && this.hbhCtx && this.sframeCtx); }
    protectGroupPacket(rtpPacket) {
        const headerSize = rtpPacket.header.size();
        const plain = new Uint8Array(headerSize + rtpPacket.payload.length);
        rtpPacket.header.encode(plain); plain.set(rtpPacket.payload, headerSize);
        this.hbhTxCount++;
        return this.hbhCtx.protect(plain, headerSize);
    }
    peerSenderIds() {
        const ids = new Set();
        const add = (jid) => { if (!jid) return; ids.add(jid); const base = toUserJid(jid); ids.add(base); ids.add(base.replace('@', ':0@')); };
        add(this.srtpRecvJid); add(this.acceptedByJid);
        for (const d of this.groupJoinedDevices) add(d);
        for (const u of (this.info.groupParticipants || [])) { add(u.jid); for (const d of (u.devices || [])) add(d); }
        for (const jid of (this.info.relayData?.participantJids || [])) add(jid);
        const selfBase = this.srtpSendJid ? toUserJid(this.srtpSendJid) : '';
        return [...ids].filter((id) => toUserJid(id) !== selfBase);
    }
    constructor(options) {
        this.deps = options.deps;
        this.logger = options.logger;
        this.info = options.info;
        this.delegate = options.delegate;
        this.sctpRelay = new WaManualRelay({
            logger: this.logger.child({ component: 'sctp' })
        });
        this.audioEngine = new WaAudioEngine({
            logger: this.logger.child({ component: 'audio-engine' })
        });
        this.audioEngine.setAudioSender(this);
        this.audioEngine.setOnAudioFinished(() => {
            this.delegate.emitOutboundAudioFinished(this.info);
        });
        this.videoEngine = new WaVideoEngine({
            logger: this.logger.child({ component: 'video-engine' }),
            ...(options.videoConfig || {})
        });
        this.videoEngine.setVideoSender(this);
        this.sctpRelay.on('relay_connected', () => {
            this.onRelayConnected();
        });
        this.sctpRelay.on('relay_receive', (relayInfo) => {
            this.onRelayData(relayInfo.data);
        });
    }
    get callId() {
        return this.info.callId;
    }
    onDecodedAudio = (pcm) => {
        this.audioEngine.onPlaybackData(pcm);
        this.delegate.emitInboundAudio?.(this.info, pcm);
    };
    async initMedia(selfLid, peerJid) {
        const ssrc = generateSecureSsrc(this.info.callId, this.ensureDeviceJid(selfLid));
        this.rtpSession = RtpSession.whatsappOpus(ssrc);
        this.selfSsrc = ssrc;
        this.selfSsrcJid = this.ensureDeviceJid(selfLid);
        const peerSsrc = generateSecureSsrc(this.info.callId, this.ensureDeviceJid(peerJid));
        this.peerSsrcs = [peerSsrc];
        this.logger.media('call media initialized', {
            callId: this.info.callId,
            selfSsrc: `0x${ssrc.toString(16).toUpperCase()}`,
            peerSsrc: `0x${peerSsrc.toString(16).toUpperCase()}`
        });
        this.logger.warn('[DIAG] initMedia called', {
            callId: this.info.callId,
            selfSsrc: `0x${ssrc.toString(16).toUpperCase()}`,
            peerSsrc: `0x${peerSsrc.toString(16).toUpperCase()}`,
            videoEngineIsFresh: this.videoEngine?.proc === null
        });
        this.opusCodec = await MLowCodec.create({ logger: this.logger.child({ component: 'mlow' }) });
        if (this.info.mediaType === CallMediaType.Video) {

            this.videoSsrc = generateSecureSsrc(this.info.callId, this.ensureDeviceJid(selfLid), 2);
            this.videoRtpStream = new VideoRtpStream(this.videoSsrc, videoRtpDurationSamples(this.videoEngine.frameDurationMs));
            this.videoAssembler = new H264AccessUnitAssembler();
            this.logger.media('video media initialized', {
                callId: this.info.callId,
                videoSsrc: `0x${this.videoSsrc.toString(16).toUpperCase()}`
            });
            this.logger.warn('[DIAG] video media initialized', {
                callId: this.info.callId,
                videoSsrc: `0x${this.videoSsrc.toString(16).toUpperCase()}`
            });
        }
    }
    resetOutgoingFlags() {
        this.initialTransportSent = false;
        this.outgoingPreacceptSent = false;
    }
    async acceptCall() {
        if (!this.info.canAccept) {
            throw new Error(`Call ${this.info.callId} cannot be accepted in state ${this.info.stateData.state}`);
        }
        this.info.applyTransition({ type: 'local_accepted' });
        this.delegate.emitState(this.info);
        const meId = this.deps.authClient.getCurrentCredentials()?.meJid ?? '';
        const callId = this.info.callId;
        const callCreator = this.info.callCreator;
        const peerJid = this.info.peerJid;
        const isVideo = this.info.mediaType === CallMediaType.Video;
        this.acceptedByJid = peerJid;
        this.initSrtpKeys();
        try {
            const muteNode = buildMuteV2Stanza(peerJid, callId, callCreator, 0, meId);
            await this.deps.lowLevelCoordinator.sendNode(muteNode);
        }
        catch (err) {
            this.logger.error('error sending mute_v2', {
                message: toError(err).message
            });
        }
        try {
            const transportNode = buildTransportStanza(peerJid, callId, callCreator, meId, '1', '1');
            await this.deps.lowLevelCoordinator.sendNode(transportNode);
        }
        catch (err) {
            this.logger.error('error sending transport', {
                message: toError(err).message
            });
        }
        if (this.info.encryptionKey) {
            const acceptStanza = await buildAcceptStanza(this.deps, this.info.callId, this.info.encryptionKey, this.info.peerJid, this.info.callCreator, isVideo);
            try {
                await this.deps.lowLevelCoordinator.sendNode(acceptStanza);
            }
            catch (err) {
                this.logger.error('accept send error', {
                    message: toError(err).message
                });
            }
        }
        if (this.info.relayData) {
            await this.connectRelays(this.info.relayData.endpoints);
        }
        this.logger.media('call accepted', { callId });
    }
    async rejectCall(reason = EndCallReason.Declined) {
        this.info.applyTransition({ type: 'local_rejected', reason });
        this.delegate.emitState(this.info);
        const node = buildRejectStanza(this.info.peerJid, this.info.callId, this.info.callCreator);
        try {
            await this.deps.lowLevelCoordinator.sendNode(node);
        }
        catch (err) {
            this.logger.warn('reject send failed', { message: toError(err).message });
        }
        this.cleanup();
    }
    async endCall(reason = EndCallReason.UserEnded) {
        if (this.info.isEnded)
            return;
        const connectedAt = this.info.stateData.connectedAt;
        const audioDurationMs = connectedAt ? Date.now() - connectedAt.getTime() : undefined;
        this.info.applyTransition({ type: 'terminated', reason });
        const terminateTarget = this.acceptedByJid ?? this.info.peerJid;
        const node = buildTerminateStanza(terminateTarget, this.info.callId, this.info.callCreator, audioDurationMs);
        this.delegate.emitEnded(this.info);
        this.delegate.emitState(this.info);
        try {
            await this.deps.lowLevelCoordinator.sendNode(node);
        }
        catch (err) {
            this.logger.warn('terminate send failed', { message: toError(err).message });
        }

        await new Promise((resolve) => setTimeout(resolve, 400));
        this.cleanup();
    }
    setMute(muted) {
        if (!this.info.isActive)
            return;
        this.info.applyTransition({ type: 'audio_mute_changed', muted });
        this.delegate.emitState(this.info);
        if (muted) {
            this.audioEngine.stopCapture();
        }
        else {
            this.audioEngine.startCapture();
        }
    }
    async loadAudio(audioPath) {
        this.audioEngine.setLoopMode(false);
        await this.audioEngine.loadAudioFile(audioPath);
        this.resetEncodeState();
        this.logger.media('audio loaded for call', { callId: this.info.callId });
    }
    mediaControls() {
        return {
            audio: {
                positionSec: this.audioEngine.getPositionSec(),
                durationSec: this.audioEngine.getDurationSec()
            },
            video: this.videoEngine.mediaState()
        };
    }
    seekMedia(sec) {
        const video = this.videoEngine.hasSource() && this.videoEngine.sourceKind !== 'blank'
            ? this.videoEngine.seekTo(sec) : null;
        const audio = this.audioEngine.seekTo(sec);
        if (video == null && audio == null) return null;
        return { positionSec: video ?? audio, ...this.mediaControls() };
    }
    setVideoQuality(tier) {
        const applied = this.videoEngine.setQuality(tier);
        return applied === undefined ? null : { manualTier: applied, ...this.mediaControls() };
    }
    setVideoBitrate(kbps) {
        const applied = this.videoEngine.setBitrateKbps(kbps);
        return applied === undefined ? null : { bitrateCapKbps: applied, ...this.mediaControls() };
    }
    reconnectMedia() {
        const ok = this.videoEngine.reconnectMedia();
        return ok ? this.mediaControls() : null;
    }
    setExternalAudioMode(enabled) {
        this.audioEngine.setExternalMode(enabled);
        if (enabled) {
            this.resetEncodeState();
            this.logger.debug('external audio mode enabled', { callId: this.info.callId });
        }
    }
    feedLiveAudio(data) {
        return this.audioEngine.feedExternalAudio(data);
    }
    getLiveBufferMs() {
        return this.audioEngine.getLiveBufferMs();
    }
    async sendIncomingPreaccept(peerJid) {
        try {
            const preacceptNode = buildPreacceptStanza(peerJid, this.info.callId, this.info.callCreator);
            await this.deps.lowLevelCoordinator.sendNode(preacceptNode);
        }
        catch (err) {
            this.logger.error('error sending preaccept', {
                message: toError(err).message
            });
        }
    }
    async sendIncomingRelayLatency() {
        if (!this.info.relayData)
            return;
        const meId = this.deps.authClient.getCurrentCredentials()?.meJid ?? '';
        const callId = this.info.callId;
        const callCreator = this.info.callCreator;
        const destinationJids = this.info.relayData.participantJids || [];
        const seenRelayNames = new Set();
        for (const ep of this.info.relayData.endpoints) {
            const name = ep.relayName || '';
            if (!name || seenRelayNames.has(name))
                continue;
            seenRelayNames.add(name);
            try {
                const relayData = [
                    {
                        relayName: name,
                        latency: ep.c2rRtt || 0,
                        addressBytes: ep.addressBytes
                    }
                ];
                const relayLatencyNode = buildRelayLatencyStanza(this.info.peerJid, callId, callCreator, relayData, destinationJids, meId);
                await this.deps.lowLevelCoordinator.sendNode(relayLatencyNode);
            }
            catch (err) {
                this.logger.error('error sending incoming relaylatency', {
                    relayName: name,
                    message: toError(err).message
                });
            }
        }
    }
    async handleCallAccept(node, peerJid) {
        const nodeInfo = extractNodeInfo(node);
        if (!nodeInfo)
            return;
        let srtpFromPeerKey = false;
        if (needsDecryption(nodeInfo.tag)) {
            try {
                const peerCallKey = await decryptCallKey(this.deps, nodeInfo.innerNode, peerJid, this.logger.child({ component: 'signaling' }));
                if (peerCallKey) {
                    const ourCallKey = this.info.encryptionKey;
                    const keysMatch = ourCallKey
                        ? uint8TimingSafeEqual(ourCallKey, peerCallKey)
                        : false;
                    if (!keysMatch && ourCallKey) {
                        const meLid = this.deps.authClient.getCurrentCredentials()?.meLid;
                        const meJid = this.deps.authClient.getCurrentCredentials()?.meJid;
                        const ourCredJid = meLid || meJid || '';
                        const ourBase = ourCredJid ? toUserJid(ourCredJid) : '';
                        const participants = this.info.relayData?.participantJids || [];
                        const ourDeviceJid = participants.find((jid) => {
                            const jBase = toUserJid(jid);
                            return jBase === ourBase && /:\d+@/.test(jid);
                        }) || ourCredJid;
                        if (ourDeviceJid && peerJid) {
                            try {
                                const sendKeying = derivePerJidSrtpKey(ourCallKey, this.ensureDeviceJid(ourDeviceJid));
                                const recvKeying = derivePerJidSrtpKey(peerCallKey, this.ensureDeviceJid(peerJid));
                                this.srtpSession = new SrtpSession(sendKeying, recvKeying, SRTP_SEND_AUTH_TAG_LEN, SRTP_RECV_AUTH_TAG_LEN);
                                this.appDataSrtpSession = new SrtpSession(sendKeying, recvKeying, SRTP_SEND_AUTH_TAG_LEN, SRTP_RECV_AUTH_TAG_LEN);
                                this.audioRtcpSession = new SrtcpSendContext(sendKeying);
                                if (this.info.mediaType === CallMediaType.Video) {
                                    this.videoSrtpSession = new SrtpSession(sendKeying, recvKeying, SRTP_SEND_AUTH_TAG_LEN, SRTP_RECV_AUTH_TAG_LEN);
                                    this.videoRtcpSession = new SrtcpSendContext(sendKeying);
                                }
                                srtpFromPeerKey = true;
                                this.logger.debug('srtp re-initialized with peer call_key', {
                                    callId: this.info.callId
                                });
                            }
                            catch (err) {
                                this.logger.error('per-jid srtp re-derivation failed', {
                                    message: toError(err).message
                                });
                            }
                        }
                    }
                }
            }
            catch (err) {
                this.logger.error('accept decrypt error', {
                    message: toError(err).message
                });
            }
        }
        try {
            this.info.applyTransition({ type: 'remote_accepted' });
            this.delegate.emitState(this.info);
        }
        catch (err) {
            this.logger.trace('call transition skipped', { message: toError(err).message });
        }
        const meId = this.deps.authClient.getCurrentCredentials()?.meJid ?? '';
        const meLid = this.deps.authClient.getCurrentCredentials()?.meLid;
        const ourJid = meLid || meId;
        const ourBase = ourJid ? toUserJid(ourJid) : '';
        const callId = this.info.callId;
        const callCreator = this.info.callCreator;
        const acceptingDeviceJid = peerJid;
        this.acceptedByJid = acceptingDeviceJid;
        if (this.actualPeerSsrc !== null) {
            const calculatedJid = this.ensureDeviceJid(acceptingDeviceJid);
            this.logger.debug('accept keeping actual peer ssrc', {
                callId,
                actualPeerSsrc: `0x${this.actualPeerSsrc.toString(16)}`,
                calculatedJid
            });
        }
        else {
            const peerDeviceJidForSsrc = this.ensureDeviceJid(acceptingDeviceJid);
            const acceptSsrc = generateSecureSsrc(callId, peerDeviceJidForSsrc);
            this.peerSsrcs = [acceptSsrc];
            this.logger.debug('accept ssrc assigned', {
                callId,
                jid: peerDeviceJidForSsrc,
                ssrc: `0x${acceptSsrc.toString(16)}`
            });
        }
        this.sctpRelay.setSubscriptionSsrc(this.peerSsrcs[0] ?? 0);
        this.sctpRelay.resendSubscriptions();
        if (!srtpFromPeerKey) {
            this.initSrtpKeys();
        }
        if (this.info.relayData?.participantJids) {
            const otherDevices = this.info.relayData.participantJids.filter((jid) => {
                if (jid === acceptingDeviceJid)
                    return false;
                const jidBase = toUserJid(jid);
                if (jidBase === ourBase)
                    return false;
                return true;
            });
            for (const deviceJid of otherDevices) {
                try {
                    const terminateNode = buildTerminateStanza(deviceJid, callId, callCreator, undefined, 'accepted_elsewhere');
                    await this.deps.lowLevelCoordinator.sendNode(terminateNode);
                }
                catch (err) {
                    this.logger.error('error sending terminate_elsewhere', {
                        deviceJid,
                        message: toError(err).message
                    });
                }
            }
        }
        try {
            const transportNode = buildTransportStanza(acceptingDeviceJid, callId, callCreator, meId, '1', '1');
            await this.deps.lowLevelCoordinator.sendNode(transportNode);
        }
        catch (err) {
            this.logger.error('error sending transport', {
                message: toError(err).message
            });
        }
        try {
            const muteNode = buildMuteV2Stanza(acceptingDeviceJid, callId, callCreator, 0, meId);
            await this.deps.lowLevelCoordinator.sendNode(muteNode);
        }
        catch (err) {
            this.logger.error('error sending mute_v2', {
                message: toError(err).message
            });
        }
        const acceptMsgId = node.attrs?.id;
        if (acceptMsgId) {
            try {
                const receiptNode = buildAcceptReceiptStanza(acceptingDeviceJid, acceptMsgId, callId, callCreator, ourJid);
                await this.deps.lowLevelCoordinator.sendNode(receiptNode);
            }
            catch (err) {
                this.logger.error('error sending accept receipt', {
                    message: toError(err).message
                });
            }
        }
        if (this.sctpRelay.hasConnection()) {
            try {
                this.info.applyTransition({ type: 'media_connected' });
                this.delegate.emitState(this.info);
                const MEDIA_START_DELAY_MS = 3000;
                setTimeout(() => {
                    this.logger.warn('[DIAG] delayed startMediaFlow firing (path B)', {
                        callId: this.info.callId, state: this.info.stateData.state
                    });
                    if (this.info.stateData.state === CallState.Ended) {
                        return;
                    }
                    this.startMediaFlow();
                }, MEDIA_START_DELAY_MS);
            }
            catch (err) {
                this.logger.trace('call transition skipped', { message: toError(err).message });
            }
        }
        else if (this.info.relayData) {
            await this.connectRelays(this.info.relayData.endpoints);
        }
    }
    async handleCallPreaccept(node, peerJid) {
        const nodeInfo = extractNodeInfo(node);
        if (!nodeInfo)
            return;
        if (this.info.direction === CallDirection.Outgoing && this.info.relayData) {
            const meId = this.deps.authClient.getCurrentCredentials()?.meJid ?? '';
            const callId = this.info.callId;
            const callCreator = this.info.callCreator;
            const destinationJids = this.info.relayData.participantJids || [];
            const seenRelayNames = new Set();
            for (const ep of this.info.relayData.endpoints) {
                const name = ep.relayName || '';
                if (!name || seenRelayNames.has(name))
                    continue;
                seenRelayNames.add(name);
                try {
                    const relayData = [
                        {
                            relayName: name,
                            latency: ep.c2rRtt || 0,
                            addressBytes: ep.addressBytes
                        }
                    ];
                    const relayLatencyNode = buildRelayLatencyStanza(this.info.peerJid, callId, callCreator, relayData, destinationJids, meId);
                    await this.deps.lowLevelCoordinator.sendNode(relayLatencyNode);
                }
                catch (err) {
                    this.logger.error('error sending relaylatency', {
                        relayName: name,
                        message: toError(err).message
                    });
                }
            }
            if (!this.initialTransportSent) {
                try {
                    const basePeerJid = toUserJid(peerJid);
                    const transportNode = buildTransportStanza(basePeerJid, callId, callCreator, meId);
                    await this.deps.lowLevelCoordinator.sendNode(transportNode);
                    this.initialTransportSent = true;
                }
                catch (err) {
                    this.logger.error('error sending initial transport', {
                        message: toError(err).message
                    });
                }
            }
        }
    }
    async handleCallTransport(_node) {
        const nodeInfo = extractNodeInfo(_node);
        if (!nodeInfo)
            return;
        const relays = extractRelayEndpoints(nodeInfo.innerNode);
        if (relays.length > 0 && !this.sctpRelay.hasConnection()) {
            this.info.relayData = {
                ...this.info.relayData,
                endpoints: relays
            };
            this.initGroupMedia();
            await this.connectRelays(relays);
        }
    }

    startGroupHeartbeat() {
        if (!this.info.groupJid || this.groupHeartbeatTimer) return;
        const send = () => { if (!this.info.isEnded) this.deps.lowLevelCoordinator.sendNode(buildHeartbeatStanza(this.info.callId, this.info.callCreator)).catch(() => {}); };
        send();
        this.groupHeartbeatTimer = setInterval(send, 10_000);
        this.groupHeartbeatTimer.unref?.();
    }
    async sendGroupRelayLatency(targets, force = false) {
        if (!this.info.groupJid || !this.info.relayData?.endpoints?.length || !this.sctpRelay.hasConnection()) return;
        const meId = this.deps.authClient.getCurrentCredentials()?.meJid ?? '';
        const destinations = (this.info.relayData.participantJids || []).filter((j) => toUserJid(j) !== toUserJid(this.info.callCreator));
        const answeredIps = new Set(this.sctpRelay.getAnsweredRelayIps?.() || []);
        const relays = this.info.relayData.endpoints.filter((e) => e.addressBytes && (!answeredIps.size || answeredIps.has(e.ip))).map((e,i)=>({...e,relayName:e.relayName||e.name||String(e.relayId??i)}));
        if (!relays.length) { this.logger.warn('group relaylatency skipped: no relay endpoints'); return; }
        const freshDevices = [...new Set((targets || []).filter(Boolean))].filter((t) => !this.groupRelayLatencySentTo.has(t));
        if (!freshDevices.length && this.groupRelayAnnounced && !force) return;
        freshDevices.forEach((t) => this.groupRelayLatencySentTo.add(t));
        const callAddr = `${this.info.callId}@call`;
        // Eleito = endpoint realmente conectado de menor RTT; transport anuncia ele,
        // nao relays[0] cego (diag elected=-/rtpRx=0: peer elegia relay sem nos).
        const connectedKeys = new Set(this.sctpRelay.getConnectedRelayKeys?.() || []);
        const elected = (force && this.electedRelayEndpoint ? relays.find((e) => e.ip === this.electedRelayEndpoint.ip) : null) || relays.filter((e) => connectedKeys.has(e.ip)).sort((a,b)=>(a.c2rRtt??Infinity)-(b.c2rRtt??Infinity))[0] || relays[0];
        this.electedRelayEndpoint = elected;
        this.sctpRelay.setElectedRelayIp?.(elected.ip);
        this.info.electedRelayIdx = this.info.relayData.endpoints.findIndex((e) => e.ip === elected.ip && (e.relayName || '') === (elected.relayName || ''));
        try {
            // zapo: relaylatency pro peer (user JID), destination completa em
            // cada stanza, so relays que responderam; transport type 0 sem te.
            const dests = destinations.length ? destinations : freshDevices;
            const peerUser = dests.length ? toUserJid(dests[0]) : callAddr;
            for (const e of relays) {
                const relay = [{ relayName: e.relayName, latency: e.c2rRtt || 0, addressBytes: e.addressBytes }];
                const node = buildRelayLatencyStanza(peerUser, this.info.callId, this.info.callCreator, relay, dests, meId);
                node.attrs.to = peerUser;
                await this.deps.lowLevelCoordinator.sendNode(node);
            }
            await this.deps.lowLevelCoordinator.sendNode(buildTransportStanza(peerUser, this.info.callId, this.info.callCreator, meId, '0', '0')); this.groupRelayLatencyAt=Date.now(); this.groupTransportAt=Date.now();
            this.sctpRelay.sendBindingRequests?.();
            await this.deps.lowLevelCoordinator.sendNode(buildMuteV2Stanza(callAddr, this.info.callId, this.info.callCreator, 0, meId));
            this.groupRelayAnnounced = true;
            this.logger.media('group relaylatency+transport sent', { callId: this.info.callId, relays: relays.length });
        } catch (err) { freshDevices.forEach((t) => this.groupRelayLatencySentTo.delete(t)); this.logger.warn('group relaylatency failed', { message: toError(err).message }); }
    }
    async runGroupRekey(tx, devices, reason) {
        if (!devices.length) { this.logger.warn('group rekey skipped: no device jid for connected participants'); return false; }
        const callKey = generateCallKey();
        this.lastRekeyTx = tx; this.groupRekeyTx = tx;
        this.info.encryptionKey = callKey;
        this.initSrtpKeys?.();
        this.firstPacketSent = false; this.videoKeyframeRequired = true;
        let sent = 0;
        for (const device of devices) {
            try { await this.deps.lowLevelCoordinator.sendNode(await buildEncRekeyStanza(this.deps, this.info.callId, this.info.callCreator, tx, device, callKey)); sent++; this.groupKeyDeliveredTo.add(device); }
            catch (err) { this.logger.warn('group rekey send failed', { message: toError(err).message }); }
        }
        this.logger.media('group enc_rekey sent', { callId: this.info.callId, devices: sent, total: devices.length, tx, reason });
        return sent > 0;
    }
    announceGroupVideo(devs) {
        if (this.info.mediaType !== CallMediaType.Video || !devs?.length) return;
        const fresh = devs.filter((d) => !this.groupVideoAnnouncedTo?.has(d));
        if (!fresh.length) return;
        (this.groupVideoAnnouncedTo ??= new Set());
        fresh.forEach((d) => this.groupVideoAnnouncedTo.add(d));
        this.groupVideoAnnounced = true; this.videoAnnounceCount = (this.videoAnnounceCount || 0) + fresh.length + 1;
        this.videoKeyframeRequired = true;
        for (const to of [`${this.info.callId}@call`, ...fresh])
            this.deps.lowLevelCoordinator.sendNode(buildVideoStateStanza(to, this.info.callId, this.info.callCreator, VideoState.Enabled, { dec: 'H264', deviceOrientation: 0 })).catch(() => {});
    }
    async handleGroupInfo(groupInfo, wrapperAttrs) {
        if (!groupInfo) return;
        const flag = (v) => v !== undefined && v !== null && !['0','false',''].includes(String(v).toLowerCase());
        const users=[]; const walk=(n)=>{for(const c of (Array.isArray(n?.content)?n.content:[])){if(c.tag==='user'||c.tag==='participant')users.push(c); else walk(c);}}; walk(groupInfo);
        const roster = users.map((u) => ({
            jid: u.attrs?.jid||u.attrs?.lid||u.attrs?.pn, state: String(u.attrs?.state||u.attrs?.status||'').toLowerCase(),
            rekey: flag(u.attrs?.rekey), tx: Number(u.attrs?.['transaction-id']),
            devices: getNodeChildrenByTag(u, 'device').map((d) => d.attrs?.jid).filter(Boolean)
        })).filter((u) => u.jid);
        this.info.groupParticipants = roster;
        const connected = roster.filter((u) => ['connected','active','joined','in_call','incall','1'].includes(u.state)); this.groupRosterStates=roster.map(u=>u.state||'sem-estado'); this.logger.media('group roster update',{callId:this.info.callId,roster:roster.length,connected:connected.length,states:roster.map(u=>u.state)});
        const creds = this.deps.authClient.getCurrentCredentials();
        const selfBase = toUserJid(creds?.meLid || creds?.meJid || '');
        const others = connected.filter((u) => toUserJid(u.jid) !== selfBase);
        if (others.length) {
            const peerAntes = this.acceptedByJid;
            if (!this.acceptedByJid) this.acceptedByJid = others[0].devices[0] || others[0].jid;
            // enc_rekey pode chegar antes do roster: recv key derivada de
            // callId@call nao vale. Re-deriva quando o peer real aparece.
            if (this.info.encryptionKey && this.acceptedByJid && this.srtpRecvJid !== this.ensureDeviceJid(this.acceptedByJid)) this.initSrtpKeys();
            this.announceGroupVideo(others.flatMap((u) => u.devices.length ? u.devices : [u.jid]));
            this.delegate.emitState?.(this.info);
            const joinedNow = others.flatMap((u) => u.devices.length ? u.devices : [u.jid]);
            const novoJoin = joinedNow.some((d) => !this.groupAnnouncedJoinDevices?.has(d));
            (this.groupAnnouncedJoinDevices ??= new Set());
            joinedNow.forEach((d) => this.groupAnnouncedJoinDevices.add(d));
            if (novoJoin) { this.firstPacketSent = false; this.videoKeyframeRequired = true; }
            this.sendGroupRelayLatency(joinedNow, novoJoin).catch(() => {});
            if (this.sctpRelay.hasConnection()) this.scheduleMediaFlow(300);
        }
        const joinedDevices = [...new Set(others.flatMap((u) => u.devices.length ? u.devices : (this.info.relayData?.participantJids || []).filter((j) => toUserJid(j) === toUserJid(u.jid))))];
        joinedDevices.forEach((d)=>this.groupJoinedDevices.add(d));
        if (joinedDevices.length) {
            // SSRC e HKDF da string exata do JID: o peer pode derivar do device
            // em PN ou LID. Assinar as duas formas, audio/video/app-data, de
            // TODOS os devices que entraram (antes: so o primeiro, so audio).
            const variants = new Set();
            for (const d of joinedDevices) {
                const dev = this.ensureDeviceJid(d);
                const m = dev.match(/^([^:@]+)(?::(\d+))?@(.+)$/);
                const forms = new Set([dev]);
                if (m) for (const srv of ['lid', 's.whatsapp.net']) forms.add(`${m[1]}:${m[2] || 0}@${srv}`);
                for (const f of forms) for (const c of [0, 2, 6]) variants.add(generateSecureSsrc(this.info.callId, f, c));
            }
            this.peerSsrcs = [...variants];
            const primaryPeerSsrc = generateSecureSsrc(this.info.callId, this.ensureDeviceJid(joinedDevices[0]), 0);
            this.sctpRelay.setSubscriptionSsrcs?.([primaryPeerSsrc]);
            this.sctpRelay.setSubscriptionSsrc(primaryPeerSsrc);
            if (this.sctpRelay.hasConnection()) this.sctpRelay.resendSubscriptions?.();
        }
        const selfConnected = connected.some((u)=>toUserJid(u.jid)===selfBase);
        // O servidor nomeia o rekey master com flag rekey no group_info OU no participante;
        // transaction-id pode vir no group_info, no group_update ou no participante.
        const announced = flag(groupInfo.attrs?.rekey) || roster.some((u) => u.rekey);
        this.groupRekeyAnnounced = announced;
        const txCandidates = [groupInfo.attrs?.['transaction-id'], wrapperAttrs?.['transaction-id'], ...roster.map((u) => u.tx)].map(Number).filter(Number.isFinite);
        const explicitTx = txCandidates.length ? Math.max(...txCandidates) : null;
        const uncovered = joinedDevices.filter((d) => !this.groupKeyDeliveredTo.has(d));
        if (announced && selfConnected && others.length) {
            const tx = explicitTx ?? ((this.lastRekeyTx ?? 0) + 1);
            if (explicitTx !== null ? tx !== this.lastRekeyTx : uncovered.length) await this.runGroupRekey(tx, joinedDevices, 'server-flag');
        } else if (selfConnected && others.length && uncovered.length && !this.groupKeyReceived && !this.groupInitialRekeyTimer) {
            // Inicial: oferta de grupo nao leva chave. Se ninguem anunciar rekey nem
            // entregar chave em 3s, o criador assume e distribui (diag keyTx=-/rx=0).
            const isCreator = toUserJid(this.info.callCreator || '') === selfBase;
            if (isCreator) {
                this.groupInitialRekeyTimer = setTimeout(() => {
                    this.groupInitialRekeyTimer = null;
                    const pending = [...this.groupJoinedDevices].filter((d) => !this.groupKeyDeliveredTo.has(d));
                    if (!this.info.isEnded && !this.groupKeyReceived && pending.length)
                        this.runGroupRekey(explicitTx ?? ((this.lastRekeyTx ?? 0) + 1), [...this.groupJoinedDevices], 'initial-creator').catch(() => {});
                }, 3000);
                this.groupInitialRekeyTimer.unref?.();
            }
        }
    }
    async handleCallGroupUpdate(node) {
        const inner = getFirstNodeChild(node);
        let groupInfo=null; const find=(n)=>{if(groupInfo||!n)return; if(n.tag==='group_info'){groupInfo=n;return;} for(const c of (Array.isArray(n.content)?n.content:[]))find(c);}; find(node);
        await this.handleGroupInfo(groupInfo, inner?.attrs);
        const parsed = parseRelayFromAck(inner || node);
        if (parsed.relays.length) {
            const known = new Set((this.info.relayData?.endpoints || []).map((e) => e.ip));
            const novos = parsed.relays.filter((e) => !known.has(e.ip));
            if (novos.length || !this.sctpRelay.hasConnection()) {
                this.info.relayData = { ...this.info.relayData, endpoints: parsed.relays, participantJids: parsed.participantJids.length ? parsed.participantJids : this.info.relayData?.participantJids, hbhKey: parsed.hbhKey || this.info.relayData?.hbhKey, selfPid: parsed.selfPid ?? this.info.relayData?.selfPid, peerPid: parsed.peerPid ?? this.info.relayData?.peerPid };
                await this.connectRelays(parsed.relays);
                this.sendGroupRelayLatency([...this.groupJoinedDevices], true).catch(() => {});
            }
        }
        if (this.info.groupJid) this.scheduleMediaFlow(300);
    }
    async handleCallEncRekey(node, peerJid) {
        const inner = getFirstNodeChild(node);
        const epoch = Number(inner?.attrs?.['transaction-id']);
        const sendReceipt = async () => { try {
            const meId = this.deps.authClient.getCurrentCredentials()?.meLid || this.deps.authClient.getCurrentCredentials()?.meJid || '';
            if (node.attrs?.id && peerJid) await this.deps.lowLevelCoordinator.sendNode(buildEncRekeyReceiptStanza(peerJid, node.attrs.id, this.info.callId, this.info.callCreator, meId));
        } catch {} };
        if (Number.isFinite(epoch) && this.groupKeyReceived && epoch <= this.groupKeyEpoch) { await sendReceipt(); return; }
        const key = await decryptCallKey(this.deps, inner, peerJid, this.logger);
        if (!key) { await sendReceipt(); return; }
        if (Number.isFinite(epoch)) this.groupKeyEpoch = epoch;
        this.groupKeyReceived = true; this.info.encryptionKey = key;
        if (this.groupInitialRekeyTimer) { clearTimeout(this.groupInitialRekeyTimer); this.groupInitialRekeyTimer = null; }
        this.initSrtpKeys?.();
        this.firstPacketSent = false; this.videoKeyframeRequired = true;
        await sendReceipt();
        this.groupVideoAnnouncedTo?.clear(); this.announceGroupVideo([...this.groupJoinedDevices]);
        this.sctpRelay.resendSubscriptions?.();
        this.sendGroupRelayLatency([...this.groupJoinedDevices], true).catch(() => {});
        this.scheduleMediaFlow(100);
    }
    async handleCallAck(node) {
        const ackType = node.attrs?.type;
        if (ackType !== 'offer')
            return;
        const error = node.attrs?.error;
        if (error) {
            this.logger.error('ack error', { callId: this.info.callId, error, attrs: node.attrs });
            const err = new Error(`Call offer rejected by WhatsApp server (ACK error ${error})`);
            err.callId = this.info.callId;
            err.ackError = error;
            this.info.offerAckError = String(error);
            this.delegate.emitOfferAck?.(this.info, { ok: false, error: err });
            this.delegate.emitError?.(err);
            if (!this.info.isEnded) {
                this.info.applyTransition({ type: 'terminated', reason: EndCallReason.Failed });
                this.delegate.emitState(this.info);
                this.delegate.emitEnded?.(this.info);
                this.cleanup();
            }
            return;
        }
        const { relays, participantJids, uuid, selfPid, peerPid, hbhKey } = parseRelayFromAck(node);
        this.info.offerAckAt = Date.now();
        this.startGroupHeartbeat();
        this.info.offerAckError = null;
        this.delegate.emitOfferAck?.(this.info, { ok: true, relayCount: relays.length, participantCount: participantJids.length });
        this.delegate.emitState?.(this.info);
        if (relays.length > 0) {
            this.info.relayData = {
                endpoints: relays,
                participantJids,
                uuid,
                selfPid,
                peerPid,
                hbhKey
            };
            this.logger.debug('offer ack relays parsed', {
                callId: this.info.callId,
                relayCount: relays.length,
                participantCount: participantJids.length
            });
            const callKey = this.info.encryptionKey;
            let peerJids = [];
            if (participantJids.length > 0) {
                const meLid = this.deps.authClient.getCurrentCredentials()?.meLid;
                const meId = this.deps.authClient.getCurrentCredentials()?.meJid;
                const ourCredJid = meLid || meId || '';
                const ourBase = ourCredJid ? toUserJid(ourCredJid) : '';
                const ourDeviceJid = this.ensureDeviceJid(participantJids.find((jid) => {
                    const jidBase = toUserJid(jid);
                    return jidBase === ourBase && /:\d+@/.test(jid);
                }) || ourCredJid);
                peerJids = participantJids.filter((jid) => {
                    const jidBase = toUserJid(jid);
                    return jidBase !== ourBase;
                });
                const peerCandidate = peerJids.find((jid) => /:\d+@/.test(jid) && !/:0@/.test(jid)) || peerJids[0];
                const peerDeviceJid = peerCandidate ? this.ensureDeviceJid(peerCandidate) : undefined;
                const newSelfSsrc = generateSecureSsrc(this.info.callId, ourDeviceJid);
                if (newSelfSsrc !== this.selfSsrc) {
                    this.selfSsrc = newSelfSsrc;
                    this.selfSsrcJid = ourDeviceJid;
                    this.rtpSession = RtpSession.whatsappOpus(newSelfSsrc);
                }
                if (peerDeviceJid) {
                    const peerDeviceSsrc = generateSecureSsrc(this.info.callId, peerDeviceJid);
                    this.peerSsrcs = [peerDeviceSsrc];
                }
                if (this.info.mediaType === CallMediaType.Video) {
                    const newVideoSsrc = generateSecureSsrc(this.info.callId, ourDeviceJid, 2);
                    if (newVideoSsrc !== this.videoSsrc) {
                        this.videoSsrc = newVideoSsrc;
                        this.videoRtpStream = new VideoRtpStream(newVideoSsrc, videoRtpDurationSamples(this.videoEngine.frameDurationMs));
                    }
                }
                if (callKey) {
                    this.initSrtpKeys();
                }
                else {
                    this.logger.media('no call_key, srtp not initialized', {
                        callId: this.info.callId
                    });
                }
            }
            if (this.info.isInitiator && !this.info.groupJid && !this.outgoingPreacceptSent) {
                try {
                    const preacceptNode = buildPreacceptStanza(this.info.peerJid, this.info.callId, this.info.callCreator);
                    await this.deps.lowLevelCoordinator.sendNode(preacceptNode);
                    this.outgoingPreacceptSent = true;
                }
                catch (err) {
                    this.logger.error('error sending preaccept (caller)', {
                        message: toError(err).message
                    });
                }
            }
            await this.connectRelays(relays);
            if (this.info.groupJid) { await this.handleGroupInfo([...(node.content || [])].find((c) => c.tag === 'group_info') || [...(getFirstNodeChild(node)?.content || [])].find((c) => c.tag === 'group_info')); this.scheduleMediaFlow(300); }
            if (this.srtpSession &&
                this.rtpSession &&
                this.opusCodec &&
                this.sctpRelay.hasConnection()) {
                this.audioEngine.startSilenceCapture();
            }
        }
    }
    async handleCallRelaylatency(node, peerJid) {
        const nodeInfo = extractNodeInfo(node);
        if (!nodeInfo)
            return;
        const inner = nodeInfo.innerNode;
        const callId = inner.attrs?.['call-id'] || this.info.callId;
        const callCreator = inner.attrs?.['call-creator'] || this.info.callCreator;
        const teNodes = getNodeChildrenByTag(inner, 'te');
        if (teNodes.length === 0)
            return;
        const destinationJids = this.info.relayData?.participantJids || [];
        if (destinationJids.length > 0) {
            const forwardNode = buildRelaylatencyForwardStanza(peerJid, callId, callCreator, teNodes, destinationJids);
            try {
                await this.deps.lowLevelCoordinator.sendNode(forwardNode);
            }
            catch (err) {
                this.logger.error('error forwarding relaylatency', {
                    message: toError(err).message
                });
            }
        }
    }
    handleRelayElection(node) {
        const inner = getFirstNodeChild(node);
        if (!inner)
            return;
        let electedRelayIdx;
        if (inner.attrs?.['elected_relay_idx'] !== undefined) {
            const parsed = Number(inner.attrs['elected_relay_idx']);
            if (Number.isSafeInteger(parsed) && parsed >= 0)
                electedRelayIdx = parsed;
        }
        else if (inner.attrs?.['relay_id'] !== undefined) {
            const parsed = Number(inner.attrs['relay_id']);
            if (Number.isSafeInteger(parsed) && parsed >= 0)
                electedRelayIdx = parsed;
        }
        else if (inner.content instanceof Uint8Array) {
            const bytes = inner.content;
            if (bytes.length >= 4)
                electedRelayIdx = readUInt32BE(bytes, 0);
            else if (bytes.length > 0)
                electedRelayIdx = bytes[0];
        }
        if (electedRelayIdx !== undefined) {
            this.info.electedRelayIdx = electedRelayIdx;
            this.logger.media('relay election received', { callId: this.info.callId, electedRelayIdx });
            const ep = this.info.relayData?.endpoints?.[electedRelayIdx];
            if (ep) {
                this.electedRelayEndpoint = ep;
                const connectedKeys = new Set(this.sctpRelay.getConnectedRelayKeys?.() || []);
                const already = connectedKeys.has(ep.ip);
                Promise.race([already ? Promise.resolve() : this.connectRelays(this.info.relayData.endpoints), new Promise((r) => setTimeout(r, 5000))]).then(() => this.sendGroupRelayLatency([...this.groupJoinedDevices], true)).catch(() => {});
            }
        }
    }
    async handleCallMuteV2(node, peerJid) {
        const nodeInfo = extractNodeInfo(node);
        if (!nodeInfo)
            return;
        const meId = this.deps.authClient.getCurrentCredentials()?.meJid ?? '';
        const callId = this.info.callId;
        const callCreator = this.info.callCreator;
        if (!this.isOwnAccountJid(peerJid)) {
            const payload = parseMuteV2(nodeInfo.innerNode);
            if (!payload.isRequest && payload.muted !== null && this.info.stateData.peerAudioMuted !== payload.muted) {
                this.info.stateData.peerAudioMuted = payload.muted;
                this.delegate.emitPeerMute?.(this.info, payload.muted);
            }
        }
        try {
            const muteNode = buildMuteV2Stanza(peerJid, callId, callCreator, 0, meId);
            await this.deps.lowLevelCoordinator.sendNode(muteNode);
        }
        catch (err) {
            this.logger.error('error sending mute_v2 response', {
                message: toError(err).message
            });
        }
    }
    isOwnAccountJid(jid) {
        const creds = this.deps.authClient.getCurrentCredentials();
        const user = toUserJid(jid);
        return ((!!creds?.meLid && user === toUserJid(creds.meLid)) ||
            (!!creds?.meJid && user === toUserJid(creds.meJid)));
    }
    get videoSendActive() {
        return !!(this.videoRtpStream && this.videoSrtpSession);
    }
    async setHandRaised(raised) {
        if (!this.info.isActive)
            return;
        if (this.info.stateData.handRaised === raised)
            return;
        const node = buildRaiseHandStanza(this.acceptedByJid ?? this.info.peerJid, this.info.callId, this.info.callCreator, raised);
        try {
            await this.deps.lowLevelCoordinator.sendNode(node);
        }
        catch (err) {
            this.logger.warn('raise hand send failed', {
                raised,
                message: toError(err).message
            });
            throw err;
        }
        this.info.applyTransition({ type: 'hand_raise_changed', raised });
        this.delegate.emitState(this.info);
    }
    async setScreenShare(sharing) {
        if (!this.info.isActive)
            return;
        if (this.info.stateData.screenSharing === sharing)
            return;
        if (sharing && !this.videoSendActive) {
            throw new Error(`Call ${this.info.callId} carries no video to share the screen on`);
        }
        const peerDeviceJid = this.acceptedByJid ?? this.info.peerJid;
        const state = sharing ? WA_SCREEN_SHARE_STATE.Started : WA_SCREEN_SHARE_STATE.Stopped;
        try {
            await this.deps.lowLevelCoordinator.sendNode(buildScreenShareStanza(peerDeviceJid, this.info.callId, this.info.callCreator, state));
        }
        catch (err) {
            this.logger.warn('screen share request failed', {
                sharing,
                message: toError(err).message
            });
            throw err;
        }
        this.info.applyTransition({ type: 'screen_share_changed', sharing });
        this.delegate.emitState(this.info);
    }
    handleCallUserAction(node, peerJid) {
        this.applyPeerRaiseHand(node, peerJid);
    }
    handleCallRaiseHand(node, peerJid) {
        this.applyPeerRaiseHand(node, peerJid);
    }
    applyPeerRaiseHand(node, peerJid) {
        const nodeInfo = extractNodeInfo(node);
        if (!nodeInfo)
            return;
        if (this.isOwnAccountJid(peerJid))
            return;
        const raised = parseRaiseHandState(nodeInfo.innerNode);
        if (raised === null)
            return;
        const raisedHands = this.info.raisedHands;
        if (raisedHands.has(peerJid) === raised)
            return;
        if (raised) {
            if (raisedHands.size >= 64)
                return;
            raisedHands.add(peerJid);
        }
        else {
            raisedHands.delete(peerJid);
        }
        this.delegate.emitHandRaise?.(this.info, peerJid, raised);
    }
    handleCallScreenShare(node) {
        const nodeInfo = extractNodeInfo(node);
        if (!nodeInfo)
            return;
        const share = parseScreenShareNode(nodeInfo.innerNode);
        if (!share)
            return;
        this.info.peerScreenShare = share;
        this.delegate.emitScreenShare?.(this.info, share);
        this.delegate.emitState(this.info);
    }
    sendReaction(reaction) {
        if (!this.appDataStream || !this.appDataSrtpSession)
            return false;
        if (!this.info.isActive)
            return false;
        return this.appDataStream.sendReaction(reaction);
    }
    openAppDataStream(selfDeviceJid) {
        const ssrc = generateSecureSsrc(this.info.callId, selfDeviceJid, 6);
        this.appDataStream?.close();
        this.appDataStream = new WaAppDataStream({
            logger: this.logger.child({ component: 'app-data' }),
            ssrc,
            sendPacket: (packet) => {
                if (!this.appDataSrtpSession)
                    return false;
                return this.sctpRelay.broadcast(toArrayBuffer(this.appDataSrtpSession.protect(packet)));
            }
        });
    }
    trackPeerAppDataSsrcs(deviceJids) {
        for (const jid of deviceJids) {
            if (!jid)
                continue;
            if (this.peerAppDataSsrcs.size >= 16)
                break;
            this.peerAppDataSsrcs.add(generateSecureSsrc(this.info.callId, this.ensureDeviceJid(jid), 6));
        }
    }
    onAppDataPacket(data, payloadType, ssrc) {
        const stream = this.appDataStream;
        if (!stream || !this.appDataSrtpSession)
            return;
        try {
            const packet = this.appDataSrtpSession.unprotect(data);
            stream.observeInboundPayloadType(payloadType);
            for (const reaction of stream.receive(packet.payload, ssrc)) {
                this.delegate.emitCallReaction?.(this.info, reaction);
            }
        }
        catch (err) {
            this.logger.debug('app data packet dropped', {
                callId: this.info.callId,
                payloadType,
                message: toError(err).message
            });
        }
    }

    async handleCallVideo(node) {
        const nodeInfo = extractNodeInfo(node);
        if (!nodeInfo)
            return;
        const inner = nodeInfo.innerNode;
        const state = Number(inner.attrs?.state ?? Number.NaN);
        if (!Number.isFinite(state))
            return;
        const peerJid = this.acceptedByJid || this.info.peerJid;
        const callId = this.info.callId;
        const callCreator = this.info.callCreator;
        const sourceJid = nodeInfo.peerJid || peerJid;
        const setPeerVideo = (on) => {
            const before = this.peerVideoJids.size;
            if (on)
                this.peerVideoJids.add(sourceJid);
            else
                this.peerVideoJids.delete(sourceJid);
            this.peerVideoActive = this.peerVideoJids.size > 0;
            return { before, after: this.peerVideoJids.size };
        };
        this.logger.media('inbound video state', { callId, state });
        switch (state) {
            case VideoState.UpgradeRequest:
            case VideoState.UpgradeRequestV2: {
                setPeerVideo(true);
                this.peerVideoUpgradePending = true;
                await this.enableVideoMidCall();
                try {
                    const accept = buildVideoStateStanza(peerJid, callId, callCreator, VideoState.UpgradeAccept, { dec: VideoDecAccept });
                    await this.deps.lowLevelCoordinator.sendNode(accept);
                }
                catch (err) {
                    this.logger.error('error sending video upgrade accept', { callId, message: toError(err).message });
                }
                this.peerVideoUpgradePending = false;
                this.info.mediaType = CallMediaType.Video;
                this.info.stateData.videoOff = false;
                this.delegate.emitState(this.info);
                this.delegate.emitVideoState?.(this.info, { active: true, upgrade: true, raw: state, jid: sourceJid });
                break;
            }
            case VideoState.Disabled:
            case VideoState.Stopped: {
                const { before, after } = setPeerVideo(false);
                if (state === VideoState.Disabled && before === after)
                    break;
                this.delegate.emitVideoState?.(this.info, {
                    active: false,
                    upgrade: false,
                    raw: state,
                    direction: 'inbound',
                    jid: sourceJid,
                    allOff: before > 0 && after === 0
                });
                break;
            }
            case VideoState.UpgradeReject:
            case VideoState.UpgradeCancel: {
                this.disableVideoMidCall({ keepSource: true });
                this.delegate.emitVideoState?.(this.info, { active: false, upgrade: false, raw: state });
                break;
            }
            case VideoState.Enabled: {
                setPeerVideo(true);
                this.delegate.emitVideoState?.(this.info, { active: true, upgrade: false, raw: state, direction: 'inbound', jid: sourceJid });
                break;
            }
            default:
                break;
        }
    }

    async startVideoMidCall() {
        const peerJid = this.acceptedByJid || this.info.peerJid;
        const request = buildVideoStateStanza(peerJid, this.info.callId, this.info.callCreator, VideoState.UpgradeRequestV2, { dec: VideoDecRequest });
        await this.deps.lowLevelCoordinator.sendNode(request);
        await this.enableVideoMidCall();
        this.info.mediaType = CallMediaType.Video;
        this.info.stateData.videoOff = false;
        this.delegate.emitState(this.info);
        this.delegate.emitVideoState?.(this.info, { active: true, upgrade: true, raw: VideoState.UpgradeRequestV2 });
    }
    async enableVideoMidCall() {
        if (this.videoRtpStream && this.videoSrtpSession)
            return;
        const creds = this.deps.authClient.getCurrentCredentials();
        const selfLid = creds?.meLid || creds?.meJid || '';
        if (!this.videoSsrc) {
            this.videoSsrc = generateSecureSsrc(this.info.callId, this.ensureDeviceJid(selfLid), 2);
        }
        this.videoRtpStream = new VideoRtpStream(this.videoSsrc, videoRtpDurationSamples(this.videoEngine.frameDurationMs));

        if (this.srtpSession) {
            const meLid = creds?.meLid;
            const meId = creds?.meJid;
            const ourBase = toUserJid(meLid || meId || '');
            const participants = this.info.relayData?.participantJids || [];
            const ourDeviceJid = this.ensureDeviceJid(participants.find((jid) => toUserJid(jid) === ourBase && /:\d+@/.test(jid)) || meLid || meId || '');
            const peerDeviceJid = this.ensureDeviceJid(this.acceptedByJid || this.info.peerJid);
            try {
                const sendKeying = derivePerJidSrtpKey(this.info.encryptionKey, ourDeviceJid);
                const recvKeying = derivePerJidSrtpKey(this.info.encryptionKey, peerDeviceJid);
                this.videoSrtpSession = new SrtpSession(sendKeying, recvKeying, SRTP_SEND_AUTH_TAG_LEN, SRTP_RECV_AUTH_TAG_LEN);
                this.videoRtcpSession = new SrtcpSendContext(sendKeying);
            }
            catch (err) {
                this.logger.error('video srtp key derivation failed', { callId: this.info.callId, message: toError(err).message });
            }
        }
        this.videoAssembler = new H264AccessUnitAssembler();

        if (!this.videoEngine.hasSource()) {
            try {
                await this.videoEngine.loadBlankSource();
            }
            catch (err) {
                this.logger.error('blank video fallback unavailable', { callId: this.info.callId, message: toError(err).message });
            }
        }
        if (this.sctpRelay.hasConnection()) {
            this.videoEngine.start();
        }
        this.logger.media('video enabled mid-call', {
            callId: this.info.callId,
            videoSsrc: `0x${this.videoSsrc.toString(16).toUpperCase()}`,
            source: this.videoEngine.sourceKind
        });
    }

    async swapVideoSource(videoPath) {
        if (this.info.mediaType !== CallMediaType.Video) {
            throw new Error(`Call ${this.info.callId} has no active video stream to swap`);
        }
        this.videoEngine.stop({ keepSource: false });
        await this.videoEngine.loadVideoFile(videoPath);
        this.audioEngine.setLoopMode(true);
        this.videoEngine.start();
        this.logger.media('video source swapped', { callId: this.info.callId, videoPath });
    }

    async stopVideoMidCall({ keepSource = false } = {}) {
        const peerJid = this.acceptedByJid || this.info.peerJid;
        try {
            const stop = buildVideoStateStanza(peerJid, this.info.callId, this.info.callCreator, VideoState.Stopped);
            await this.deps.lowLevelCoordinator.sendNode(stop);
        }
        catch (err) {
            this.logger.error('error sending video stop', { callId: this.info.callId, message: toError(err).message });
        }
        this.disableVideoMidCall({ keepSource });
        this.info.stateData.videoOff = true;
        this.delegate.emitState(this.info);
        this.delegate.emitVideoState?.(this.info, { active: false, upgrade: false, raw: VideoState.Stopped });
    }

    disableVideoMidCall({ keepSource = false } = {}) {
        this.videoEngine.stop({ keepSource });
        this.videoRtpStream = null;
        this.videoSrtpSession = null;
        this.videoRtcpSession = null;
        this.videoAssembler = null;
        this.info.mediaType = CallMediaType.Audio;
        this.logger.media('video disabled mid-call', { callId: this.info.callId, keptSource: keepSource });
    }
    handleCallTerminate() {
        try {
            this.info.applyTransition({
                type: 'terminated',
                reason: EndCallReason.UserEnded
            });
        }
        catch (err) {
            this.logger.trace('call transition skipped', { message: toError(err).message });
        }
        this.delegate.emitEnded(this.info);
        this.delegate.emitState(this.info);
        this.cleanup();
    }
    sendCapturedAudio(data) {
        const nowMs = Date.now();
        if (this.lastCapturedAtMs !== undefined) {
            const gapMs = nowMs - this.lastCapturedAtMs;

            if (gapMs > 300) {
                this.logger.warn('captured audio frame gap larger than expected', {
                    callId: this.info.callId,
                    gapMs,
                    audioSendCount: this.audioSendCount,
                    sctpBacklog: this.sctpRelay.getSendBacklog()
                });
            }
        }
        this.lastCapturedAtMs = nowMs;
        const hasRelay = this.sctpRelay.hasConnection();
        if (!this.rtpSession || !this.srtpSession || !this.opusCodec || !hasRelay) {
            this.audioDropCount++;
            if (this.audioDropCount === 1 || this.audioDropCount % 500 === 0) {
                const missing = [
                    !this.rtpSession && 'rtpSession',
                    !this.srtpSession && 'srtpSession',
                    !this.opusCodec && 'opusCodec',
                    !hasRelay && 'relayConnection'
                ]
                    .filter(Boolean)
                    .join(', ');
                this.logger.media('audio dropped', {
                    callId: this.info.callId,
                    dropCount: this.audioDropCount,
                    missing
                });
            }
            return;
        }
        for (let i = 0; i < data.length; i++) {
            if (!Number.isFinite(data[i])) {
                data[i] = 0;
            }
        }
        const frameSamples = this.encodeFrameSamples;
        if (!this.encodeBuffer) {
            if (!this.encodeBufferA) {
                this.encodeBufferA = new Float32Array(frameSamples);
                this.encodeBufferB = new Float32Array(frameSamples);
            }
            this.encodeBuffer = this.encodeBufferA;
            this.encodeBufferPos = 0;
        }
        let offset = 0;
        while (offset < data.length) {
            const toCopy = Math.min(data.length - offset, frameSamples - this.encodeBufferPos);
            this.encodeBuffer.set(data.subarray(offset, offset + toCopy), this.encodeBufferPos);
            this.encodeBufferPos += toCopy;
            offset += toCopy;
            if (this.encodeBufferPos < frameSamples)
                break;
            const frameData = this.encodeBuffer;
            this.encodeBuffer =
                frameData === this.encodeBufferA ? this.encodeBufferB : this.encodeBufferA;
            this.encodeBufferPos = 0;
            try {
                const opusFrame = this.opusCodec.encode(frameData);
                if (opusFrame.length <= 18)
                    this.qLog.tiny++;
                this.sendOpusFrame(opusFrame, false);
                this.realAudioSendCount++;
            }
            catch (err) {
                this.logger.error('encode error', {
                    callId: this.info.callId,
                    message: toError(err).message
                });
            }
        }
    }

    async loadVideo(videoPath) {
        if (this.info.mediaType !== CallMediaType.Video) {
            throw new Error(`Call ${this.info.callId} was not started with isVideo — no video SSRC/RTP stream to send on`);
        }
        await this.videoEngine.loadVideoFile(videoPath);
        this.audioEngine.setLoopMode(true);

        if (this.mediaFlowStarted && this.sctpRelay.hasConnection()) {
            this.videoEngine.start();
        }
    }

    sendCapturedVideoAU(au, durationMs) {
        const hasRelay = this.sctpRelay.hasConnection();
        if (!this.videoRtpStream || !this.videoSrtpSession || !hasRelay) {
            this.videoDropCount++;
            if (this.videoDropCount === 1 || this.videoDropCount % 150 === 0) {
                const missing = [
                    !this.videoRtpStream && 'videoRtpStream',
                    !this.videoSrtpSession && 'videoSrtpSession',
                    !hasRelay && 'relayConnection'
                ].filter(Boolean).join(', ');
                this.logger.media('video access unit dropped', {
                    callId: this.info.callId, dropCount: this.videoDropCount, missing
                });
            }
            return;
        }
        try {
            const idr = auHasIDR(au);
            const flushesBefore = this.sctpRelay.getVideoFlushCount();
            if (flushesBefore !== this.videoFlushSeen) {
                this.videoFlushSeen = flushesBefore;
                this.videoKeyframeRequired = true;
            }
            if (this.videoKeyframeRequired && !idr)
                return;
            const mediaFrameInfo = idr ? VideoMediaFrameInfo.IDR : VideoMediaFrameInfo.Delta;
            this.videoRtpStream.setTimestampStride(videoRtpDurationSamples(durationMs));
            // FIX: split the access unit into individual NALUs and package each one
            // separately. The old code merged all NALUs into one buffer via
            // buildAccessUnitPayload() and then passed that to packageH264NALU(),
            // which treated the entire merged buffer as a single NALU (inheriting the
            // first NALU's type byte, typically SPS=7). The receiver reassembled one
            // giant malformed NALU of the wrong type, so the IDR frame was never
            // decoded and video appeared blank.
            const allNalus = splitAnnexB(au).filter(
                (n) => n.length > 0 && !DROP_NAL_TYPES.has(n[0] & 0x1f)
            );
            if (allNalus.length === 0)
                return;
            // Build the full flat list of RTP chunks for this access unit
            const allChunks = packetizeWhatsAppVideoAU(au);
            for (let i = 0; i < allChunks.length; i++) {
                const isLast = i === allChunks.length - 1;
                const header = this.videoRtpStream.nextPacket(isLast, mediaFrameInfo);
                const srtpData = this.videoSrtpSession.protect(new RtpPacket(header, allChunks[i]));
                this.sctpRelay.broadcast(toArrayBuffer(srtpData));
                this.videoOctetsSent = (this.videoOctetsSent + allChunks[i].length) >>> 0;
            }
            const flushesAfter = this.sctpRelay.getVideoFlushCount();
            if (flushesAfter !== flushesBefore) {
                this.videoFlushSeen = flushesAfter;
                this.videoKeyframeRequired = true;
            }
            else if (idr) {
                this.videoKeyframeRequired = false;
            }
            this.videoSendCount++;
            if (idr)
                this.videoIdrSendCount++;
            if (idr || this.videoSendCount === 1 || this.videoSendCount % 150 === 0) {
                this.logger.media('video sent', {
                    callId: this.info.callId, sendCount: this.videoSendCount,
                    idrSentTotal: this.videoIdrSendCount,
                    auBytes: au.length, naluCount: allNalus.length, packets: allChunks.length, idr
                });
            }
        }
        catch (err) {
            this.logger.error('error sending video', {
                callId: this.info.callId, message: toError(err).message
            });
        }
    }
    cleanup() {
        if (this.groupHeartbeatTimer) { clearInterval(this.groupHeartbeatTimer); this.groupHeartbeatTimer = null; }
        if (this.mediaStartTimer) { clearTimeout(this.mediaStartTimer); this.mediaStartTimer = null; }
        this.mediaFlowStarted = false;
        this.logger.warn('[DIAG] cleanup entered', { callId: this.info.callId, state: this.info.stateData.state });
        const opusStats = this.opusCodec?.getStats();
        this.logger.media('call stats', {
            callId: this.info.callId,
            relayPackets: this.relayPacketCount,
            recvOk: this.audioRecvCount,
            srtpErrors: this.srtpErrorCount,
            sent: this.audioSendCount,
            dropped: this.audioDropCount,
            opusOk: opusStats?.success ?? 0,
            opusErr: opusStats?.errors ?? 0,
            videoSent: this.videoSendCount,
            videoIdrSent: this.videoIdrSendCount,
            videoDropped: this.videoDropCount
        });
        this.audioEngine.setOnAudioFinished(null);
        this.audioEngine.stop();
        this.videoEngine.stop();
        this.sctpRelay.cleanup();
        if (this.rtcpTimer) {
            clearInterval(this.rtcpTimer);
            this.rtcpTimer = null;
        }
        if (this.opusCodec) {
            this.opusCodec.destroy();
            this.opusCodec = null;
        }
        this.rtpSession = null;
        this.srtpSession = null;
        this.appDataStream?.close();
        this.appDataStream = null;
        this.appDataSrtpSession = null;
        this.peerAppDataSsrcs.clear();
        this.audioRtcpSession = null;
        this.audioRtcpCname = null;
        this.audioOctetsSent = 0;
        this.videoRtpStream = null;
        this.videoSrtpSession = null;
        this.videoRtcpSession = null;
        this.videoRtcpCname = null;
        this.videoOctetsSent = 0;
        this.videoSsrc = 0;
        this.videoAssembler = null;
        this.peerVideoUpgradePending = false;
        this.peerVideoActive = false;
        this.peerVideoJids.clear();
        this.mediaStartedAtMs = null;
        this.videoSendCount = 0;
        this.videoIdrSendCount = 0;
        this.videoDropCount = 0;
        this.audioSendCount = 0;
        this.audioDropCount = 0;
        this.audioRecvCount = 0;
        this.srtpErrorCount = 0;
        this.relayPacketCount = 0;
        this.stunResponseCount = 0;
        this.selfEchoCount = 0;
        this.lastRecvSeq = -1;
        this.recvSeqGaps = 0;
        this.actualPeerSsrc = null;
        this.ssrcResubscribed = false;
        this.recvRealCount = 0;
        this.recvDtxCount = 0;
        this.initialTransportSent = false;
        this.outgoingPreacceptSent = false;
        this.firstPacketSent = false;
        this.realAudioSendCount = 0;
        this.encodeBuffer = null;
        this.encodeBufferPos = 0;
        this.acceptedByJid = null;
    }
    get encodeFrameSamples() {
        return this.opusCodec?.getFrameSize() ?? 960;
    }
    get rtpTsDelta() {
        return this.encodeFrameSamples;
    }
    sendOpusFrame(opusFrame, isSilence) {
        if (!this.rtpSession || !this.srtpSession)
            return;
        if (this.info.groupJid && !this.groupKeyReceived && !this.groupKeyDeliveredTo.size)
            return; // sem chave do epoch: nao queimar marker/seq com chave que o peer nao tem
        try {
            let rtpPayload = opusFrame;
            const authPadding = SRTP_AUTH_TAG_LEN - SRTP_SEND_AUTH_TAG_LEN;
            if (authPadding > 0) {
                if (!this.authPaddingBuffer || this.authPaddingBuffer.length !== authPadding) {
                    this.authPaddingBuffer = new Uint8Array(authPadding);
                }
                rtpPayload = concatBytes([rtpPayload, this.authPaddingBuffer]);
            }
            const marker = !this.firstPacketSent;
            const tsDelta = this.rtpTsDelta;
            const rtpPacket = this.rtpSession.createPacketWithDuration(rtpPayload, tsDelta, marker);
            if (this.debeEnabled) {
                rtpPacket.header.extension = true;
                rtpPacket.header.extensionProfile = 0xdebe;
                rtpPacket.header.extensionData = WaCallMediaSession.EMPTY_BYTES;
            }
            if (!this.firstPacketSent) {
                this.firstPacketSent = true;
            }
            // Grupo (caminho zapo/companion): E2E SRTP por remetente, sem
            // SFrame/HBH em audio/video. A pilha SFrame+HBH (4.0.21) nao
            // decifrava no telefone: Conectando + inboundRtp=0.
            const srtpData = this.srtpSession.protect(rtpPacket);
            this.sctpRelay.broadcast(toArrayBuffer(srtpData));
            this.audioSendCount++;
            this.audioOctetsSent = (this.audioOctetsSent + rtpPayload.length) >>> 0;
            if (this.audioSendCount === 1 || this.audioSendCount % 500 === 0) {
                this.logger.media('audio sent', {
                    callId: this.info.callId,
                    sendCount: this.audioSendCount,
                    opusBytes: opusFrame.length,
                    srtpBytes: srtpData.length,
                    silence: isSilence,
                    sctpBacklog: this.sctpRelay.getSendBacklog()
                });
            }
        }
        catch (err) {
            this.logger.error('error sending audio', {
                callId: this.info.callId,
                message: toError(err).message
            });
        }
    }
    ensureDeviceJid(jid) {
        if (/:\d+@/.test(jid))
            return jid;
        return jid.replace('@', ':0@');
    }
    initSrtpKeys() {
        const callKey = this.info.encryptionKey;
        if (!callKey) {
            this.logger.media('no call_key, srtp not initialized', { callId: this.info.callId });
            return;
        }
        const meLid = this.deps.authClient.getCurrentCredentials()?.meLid;
        const meId = this.deps.authClient.getCurrentCredentials()?.meJid;
        const ourCredJid = meLid || meId || '';
        const ourBase = toUserJid(ourCredJid);
        const participants = this.info.relayData?.participantJids || [];
        const rosterSelf = (this.info.groupParticipants || []).find((u) => toUserJid(u.jid) === ourBase);
        const ourDeviceJid = this.ensureDeviceJid(rosterSelf?.devices?.[0] || participants.find((jid) => {
            const jBase = toUserJid(jid);
            return jBase === ourBase && /:\d+@/.test(jid);
        }) || ourCredJid);
        let rawPeerJid = this.acceptedByJid || this.info.peerJid;
        if (!this.acceptedByJid) {
            const peerFromParticipants = participants.find((jid) => {
                const jBase = toUserJid(jid);
                return jBase !== ourBase;
            });
            if (peerFromParticipants)
                rawPeerJid = peerFromParticipants;
        }
        const peerDeviceJid = this.ensureDeviceJid(rawPeerJid);
        try {
            this.srtpSendJid = ourDeviceJid;
            const sendKeying = derivePerJidSrtpKey(callKey, ourDeviceJid);
            this.srtpRecvJid = peerDeviceJid;
            const recvKeying = derivePerJidSrtpKey(callKey, peerDeviceJid);
            this.srtpSession = new SrtpSession(sendKeying, recvKeying, SRTP_SEND_AUTH_TAG_LEN, SRTP_RECV_AUTH_TAG_LEN);
            this.appDataSrtpSession = new SrtpSession(sendKeying, recvKeying, SRTP_SEND_AUTH_TAG_LEN, SRTP_RECV_AUTH_TAG_LEN);
            this.openAppDataStream(ourDeviceJid);
            this.peerAppDataSsrcs.clear();
            this.trackPeerAppDataSsrcs([peerDeviceJid, ...participants.filter((jid) => toUserJid(jid) !== ourBase)]);
            this.audioRtcpSession = new SrtcpSendContext(sendKeying);
            if (this.info.mediaType === CallMediaType.Video) {

                this.videoSrtpSession = new SrtpSession(sendKeying, recvKeying, SRTP_SEND_AUTH_TAG_LEN, SRTP_RECV_AUTH_TAG_LEN);
                this.videoRtcpSession = new SrtcpSendContext(sendKeying);
            }
            this.startRtcpSenderReports();
            this.logger.debug('srtp per-jid keys initialized', {
                callId: this.info.callId,
                sendJid: ourDeviceJid,
                recvJid: peerDeviceJid
            });
        }
        catch (err) {
            this.logger.debug('srtp key derivation failed', {
                callId: this.info.callId,
                message: toError(err).message
            });
        }
    }

    startRtcpSenderReports() {
        if (this.rtcpTimer)
            clearInterval(this.rtcpTimer);
        if (!this.audioRtcpCname)
            this.audioRtcpCname = generateWhatsappRtcpCname();
        if (!this.videoRtcpCname)
            this.videoRtcpCname = generateWhatsappRtcpCname();
        this.rtcpTimer = setInterval(() => {
            if (!this.sctpRelay.hasConnection())
                return;
            if (++this.qLog.n % 3 === 0)
                this.logVoipQuality();
            const nowMs = Date.now();
            try {
                if (this.audioRtcpSession && this.selfSsrc) {
                    const stats = {
                        packetsSent: this.audioSendCount,
                        octetsSent: this.audioOctetsSent,
                        rtpTimestamp: this.rtpSession?.timestamp ?? 0
                    };
                    const plain = buildSenderReportWithSdes(this.selfSsrc, stats, nowMs, this.audioRtcpCname);
                    const protectedPacket = this.audioRtcpSession.protect(this.selfSsrc, plain);
                    this.sctpRelay.broadcast(toArrayBuffer(protectedPacket));
                }
                if (this.videoRtcpSession && this.videoSsrc && this.videoSendCount > 0) {
                    const stats = {
                        packetsSent: this.videoSendCount,
                        octetsSent: this.videoOctetsSent,
                        rtpTimestamp: this.videoRtpStream?.timestamp ?? 0
                    };
                    const plain = buildSenderReportWithSdes(this.videoSsrc, stats, nowMs, this.videoRtcpCname);
                    const protectedPacket = this.videoRtcpSession.protect(this.videoSsrc, plain);
                    this.sctpRelay.broadcast(toArrayBuffer(protectedPacket));
                }

                if (this.mediaStartedAtMs) {
                    const wallElapsedMs = nowMs - this.mediaStartedAtMs;
                    const audioElapsedMs = this.audioSendCount * 60;
                    const videoElapsedMs = this.videoSendCount * (1000 / this.videoEngine.frameRate);
                    this.logger.media('av sync check', {
                        callId: this.info.callId,
                        wallElapsedMs,
                        audioElapsedMs,
                        videoElapsedMs,
                        audioMinusWallMs: audioElapsedMs - wallElapsedMs,
                        videoMinusWallMs: Math.round(videoElapsedMs - wallElapsedMs)
                    });
                }
            }
            catch (err) {
                this.logger.debug('rtcp sender report failed', {
                    callId: this.info.callId,
                    message: toError(err).message
                });
            }
        }, 1500);
    }
    resetEncodeState() {
        this.encodeBuffer = null;
        this.encodeBufferPos = 0;
        this.realAudioSendCount = 0;
    }
    scheduleMediaFlow(delayMs = 300) {
        if (this.info.isEnded) return;
        if (this.mediaFlowStarted) { this.startMediaFlow(); return; }
        if (this.mediaStartTimer) return;
        this.mediaStartTimer = setTimeout(() => {
            this.mediaStartTimer = null;
            if (this.info.isEnded) return;
            if (this.sctpRelay.hasConnection() || this.info.groupJid) this.startMediaFlow();
            else this.scheduleMediaFlow(1000);
        }, delayMs);
        this.mediaStartTimer.unref?.();
    }
    onRelayConnected() {
        if (this.info.groupJid) { this.logger.media('group relay connected, starting media',{callId:this.info.callId,state:this.info.stateData.state});
            try { this.info.applyTransition({ type: 'media_connected' }); this.delegate.emitState(this.info); } catch {}
            this.scheduleMediaFlow(300);
            return;
        }
        if (this.info.stateData.state === CallState.Connecting) {
            try {
                this.info.applyTransition({ type: 'media_connected' });
                this.delegate.emitState(this.info);
                this.logger.media('relay connected', {
                    callId: this.info.callId, acceptedByJid: this.acceptedByJid ?? null
                });
                if (!this.acceptedByJid) {
                    this.logger.media('relay connected before accept, deferring media start', {
                        callId: this.info.callId
                    });
                    return;
                }
                const MEDIA_START_DELAY_MS = 3000;
                setTimeout(() => {
                    this.logger.warn('[DIAG] delayed startMediaFlow firing (path A)', {
                        callId: this.info.callId, state: this.info.stateData.state
                    });
                    if (this.info.stateData.state === CallState.Ended) {
                        return;
                    }
                    this.startMediaFlow();
                }, MEDIA_START_DELAY_MS);
            }
            catch (err) {
                this.logger.trace('call transition skipped', { message: toError(err).message });
            }
        }
    }
    onRelayData(data) {
        this.relayPacketCount++;
        if (isStunPacket(data)) {
            this.stunResponseCount++;
            return;
        }
        if (!isRtpPacket(data))
            return;
        const pt = data[1] & 0x7f;
        this.inboundRtpCount++; if (this.inboundFirstPt < 0) this.inboundFirstPt = pt;
        if (this.peerAppDataSsrcs.size > 0 && data.length >= 12) {
            const appDataSsrc = readUInt32BE(data, 8);
            if (this.peerAppDataSsrcs.has(appDataSsrc)) {
                this.onAppDataPacket(data, pt, appDataSsrc);
                return;
            }
        }
        if (pt === PayloadType.H264) {
            this.onRelayVideoData(data);
            return;
        }
        if (!this.srtpSession || !this.opusCodec)
            return;
        if (pt !== 120)
            return;
        if (data.length >= 12) {
            const ssrc = ((data[8] << 24) | (data[9] << 16) | (data[10] << 8) | data[11]) >>> 0;
            if (ssrc === this.selfSsrc) {
                this.selfEchoCount++;
                return;
            }
            if (!this.ssrcResubscribed && this.actualPeerSsrc === null) {
                this.actualPeerSsrc = ssrc;
                const knownSsrc = this.peerSsrcs.includes(ssrc);
                if (!knownSsrc) {
                    this.peerSsrcs = [ssrc];
                    this.ssrcResubscribed = true;
                    this.opusCodec.resetSequence();
                    this.lastRecvSeq = -1;
                    this.sctpRelay.setSubscriptionSsrc(this.peerSsrcs[0] ?? 0);
                    this.sctpRelay.resendSubscriptions();
                }
            }
        }
        try {
            let rtpPacket;
            try { rtpPacket = this.srtpSession.unprotect(data); }
            catch (e2eErr) {
                if (!this.groupMediaReady()) throw e2eErr;
                const header = RtpPacketHeader(data);
                const opened = this.hbhCtx.unprotect(data, header.size);
                if (!opened) { this.hbhRxFail++; throw e2eErr; }
                this.hbhRxOk++;
                const plain = this.sframeCtx.open(opened, this.peerSenderIds());
                if (plain) this.sframeRxOk++;
                rtpPacket = { header: header.parsed, payload: plain || opened };
            }
            const opusPayload = rtpPacket.payload;
            this.audioRecvCount++;
            if (opusPayload.length === 0)
                return;
            const seq = rtpPacket.header.sequenceNumber;
            if (this.lastRecvSeq >= 0) {
                const gap = ((seq - this.lastRecvSeq + 65536) % 65536) - 1;
                if (gap > 0 && gap < 0x8000)
                    this.recvSeqGaps += gap;
            }
            this.lastRecvSeq = seq;
            const isDtx = opusPayload.length <= 2;
            if (isDtx)
                this.recvDtxCount++;
            else
                this.recvRealCount++;
            this.opusCodec.decodeSequenced(seq, opusPayload, this.onDecodedAudio);
            if (this.audioRecvCount % 100 === 0) {
                const w = (this.lossWindow ??= { gaps: 0, pkts: 0 });
                const gaps = this.recvSeqGaps - w.gaps;
                const pkts = this.audioRecvCount - w.pkts;
                w.gaps = this.recvSeqGaps;
                w.pkts = this.audioRecvCount;
                const lossPct = pkts + gaps > 0 ? Math.min(100, Math.round((100 * gaps) / (pkts + gaps))) : 0;
                this.opusCodec.setExpectedPacketLossPercent(lossPct);
            }
            if (this.audioRecvCount % 1500 === 0) {
                const stats = this.opusCodec.getStats();

                this.logger.trace('audio recv stats', {
                    callId: this.info.callId,
                    recvCount: this.audioRecvCount,
                    real: this.recvRealCount,
                    dtx: this.recvDtxCount,
                    decodeOk: stats.success,
                    decodeErr: stats.errors,
                    plc: stats.plc,
                    fec: stats.fec,
                    late: stats.late
                });
            }
        }
        catch (err) {
            this.srtpErrorCount++;
            if (this.srtpErrorCount <= 5) {
                const ssrc = data.length >= 12 ? readUInt32BE(data, 8) : 0;
                this.logger.debug('srtp recv error', {
                    callId: this.info.callId,
                    errorCount: this.srtpErrorCount,
                    message: toError(err).message,
                    ssrc: `0x${ssrc.toString(16)}`
                });
            }
        }
    }

    logVoipQuality() {
        try {
            const q = this.qLog;
            const pace = this.audioEngine.takePacingStats();
            const bl = this.sctpRelay.getSendBacklog?.() ?? {};
            const sent = this.audioSendCount - q.sent;
            const octets = ((this.audioOctetsSent - q.octets) >>> 0);
            const rs = this.opusCodec?.getStats() ?? { late: 0, plc: 0, fec: 0, errors: 0 };
            const line = {
                callId: this.info.callId,
                tSec: this.mediaStartedAtMs ? Math.round((Date.now() - this.mediaStartedAtMs) / 1000) : 0,
                txFrames: sent,
                txAvgB: sent > 0 ? Math.round(octets / sent) : 0,
                txTinyPct: sent > 0 ? Math.round((100 * (this.qLog.tiny)) / sent) : 0,
                tickLate90: pace.late90,
                tickLate200: pace.late200,
                tickBurst: pace.burst20,
                tickMaxGapMs: pace.maxGap,
                loopP50ms: pace.loopP50,
                loopP99ms: pace.loopP99,
                loopMaxMs: pace.loopMax,
                sctpInFlight: bl.inFlight ?? 0,
                sctpQueuedAudio: bl.queuedAudio ?? 0,
                sctpRetx: (bl.retransmits ?? 0) - q.retx,
                aLagMs: this.mediaStartedAtMs ? this.audioSendCount * 60 - (Date.now() - this.mediaStartedAtMs) : 0,
                vLagMs: this.mediaStartedAtMs && this.videoSendCount > 0 && this.videoEngine?.frameRate
                    ? Math.round(this.videoSendCount * (1000 / this.videoEngine.frameRate) - (Date.now() - this.mediaStartedAtMs))
                    : 0,
                vRestarts: this.videoEngine?._restartCount ?? 0,
                relayRx: this.relayPacketCount,
                srtpErr: this.srtpErrorCount,
                stun: this.sctpRelay.getRxStunStats?.() ?? {},
                rxPkts: this.audioRecvCount - q.rx,
                rxLate: rs.late - q.late,
                rxPlc: rs.plc - q.plc,
                rxFec: rs.fec - q.fec,
                rxDecErr: rs.errors - q.errors
            };
            this.logger.warn('[VOIPQ] ' + JSON.stringify(line));
            q.sent = this.audioSendCount;
            q.octets = this.audioOctetsSent;
            q.tiny = 0;
            q.retx = bl.retransmits ?? 0;
            q.rx = this.audioRecvCount;
            q.late = rs.late;
            q.plc = rs.plc;
            q.fec = rs.fec;
            q.errors = rs.errors;
        }
        catch (err) {
            this.logger.trace('voip quality log failed', { message: toError(err).message });
        }
    }
    onRelayVideoData(data) {
        if (!this.videoSrtpSession || !this.videoAssembler)
            return;
        try {
            let rtpPacket;
            try { rtpPacket = this.videoSrtpSession.unprotect(data); }
            catch (e2eErr) {
                if (!this.groupMediaReady()) throw e2eErr;
                const header = RtpPacketHeader(data);
                const opened = this.hbhCtx.unprotect(data, header.size);
                if (!opened) { this.hbhRxFail++; throw e2eErr; }
                this.hbhRxOk++;
                const plain = this.sframeCtx.open(opened, this.peerSenderIds());
                if (plain) this.sframeRxOk++;
                rtpPacket = { header: header.parsed, payload: plain || opened };
            }
            const [accessUnit, complete] = this.videoAssembler.push(rtpPacket.header.sequenceNumber, rtpPacket.header.marker, rtpPacket.payload);
            if (complete && accessUnit) {
                this.delegate.emitInboundVideo?.(this.info, accessUnit);
            }
        }
        catch (err) {
            this.srtpErrorCount++;
            if (this.srtpErrorCount <= 5) {
                this.logger.debug('video srtp recv error', {
                    callId: this.info.callId,
                    message: toError(err).message
                });
            }
        }
    }
    diagnostics() {
        const relay = this.sctpRelay.getDiagnostics?.() || {};
        if ((relay.relayRxAgeMs ?? -1) > 3000 && this.videoEngine?.isRunning?.()) this.videoEngine.reportCongestion?.(1);
        return { state:this.info.stateData?.state, group:!!this.info.groupJid, roster:this.info.groupParticipants?.length||0, rosterStates:this.groupRosterStates, joinedDevices:this.groupJoinedDevices.size, subs:this.sctpRelay.subscriptionSsrcs?.length||0, audioSamples:this.audioEngine?.audioBuffer?.length||0, audioPos:this.audioEngine?.audioPosition||0, audioFinished:!!this.audioEngine?.audioFinished, keyTx:this.groupRekeyTx, rekeyFlag:this.groupRekeyAnnounced, keyReceived:this.groupKeyReceived, keyDevices:this.groupKeyDeliveredTo.size, relayOpen:this.sctpRelay.hasConnection(), relayEndpoints:this.info.relayData?.endpoints?.length||0, electedRelay:this.info.electedRelayIdx ?? null, relayLatencySent:!!this.groupRelayLatencyAt, transportSent:!!this.groupTransportAt, allocOk:relay.allocOk||0, allocSent:relay.allocSent||0, pingSent:relay.pingSent||0, staleRefreshes:relay.staleRefreshes||0, relayRxAgeMs:relay.relayRxAgeMs??-1, allocErr:relay.allocErr||0, bindReq:relay.bindReq||0, bindAnswered:relay.bindAnswered||0, bindSent:relay.bindSent||0, relayConnected:relay.connected||0, pong:relay.pong||0, rtpTx:this.audioSendCount, rtpRx:this.audioRecvCount, videoTx:this.videoSendCount, videoIdr:this.videoIdrSendCount, videoAnnounced:this.videoAnnounceCount||0, videoKbps:this.videoEngine?.currentBitrateKbps||0, videoTier:this.videoEngine?.tier??0, videoFps:this.videoEngine?.currentFps||0, videoQueue:this.videoEngine?.auQueue?.length||0, videoDropped:this.videoEngine?.auDropped||0, srtpErr:this.srtpErrorCount, relayRx:this.relayPacketCount, ssrc:this.selfSsrc?('0x'+this.selfSsrc.toString(16)):'0', videoSsrc:this.videoSsrc?('0x'+this.videoSsrc.toString(16)):'0', selfDevice:(this.selfSsrcJid.match(/:(\d+)@/)?.[1]||'?'), hbhKeyLen:this.info.relayData?.hbhKey?.length||0, keyEpoch:this.groupKeyEpoch, sendDev:(this.srtpSendJid.match(/:(\d+)@(.+)$/)?.slice(1).join('@')||'-'), recvDev:(this.srtpRecvJid.match(/:(\d+)@(.+)$/)?.slice(1).join('@')||'-'), inboundRtp:this.inboundRtpCount, inboundPt:this.inboundFirstPt, hbhTx:this.hbhTxCount, hbhRxOk:this.hbhRxOk, hbhRxFail:this.hbhRxFail, sframeRxOk:this.sframeRxOk, hbhReady:!!this.hbhCtx, sframeReady:!!this.sframeCtx };
    }
    async connectRelays(endpoints) {
        this.logger.debug('connecting relays', {
            callId: this.info.callId,
            endpointCount: endpoints.length
        });
        const seen = new Set();
        const uniqueEndpoints = [];
        for (const ep of endpoints) {
            if ((ep.protocol ?? 0) !== 0)
                continue;
            const key = `${ep.ip}:${ep.port}`;
            if (!seen.has(key)) {
                seen.add(key);
                uniqueEndpoints.push(ep);
            }
        }
        const usable = uniqueEndpoints.filter((ep) => ep.key && ep.rawToken);

        const inbound = this.info.direction === CallDirection.Incoming;
        let chosen = null;
        if (inbound) {
            chosen = usable.find((ep) => ep.isFna) ?? null;
        }
        if (!chosen) {
            chosen =
                usable.find((ep) => !ep.isFna && parseInt(ep.authTokenId, 10) !== 0) ??
                usable.find((ep) => !ep.isFna) ??
                usable[0] ??
                null;
        }
        const WA_RELAY_PORT = 3478;
        const toRelayCfg = (ep) => ({ ip: ep.ip, port: WA_RELAY_PORT, token: ep.token, authToken: ep.authToken, rawAuthToken: ep.rawAuthToken, rawToken: ep.rawToken, key: ep.key, relayId: ep.relayId, name: ep.relayName || `${ep.ip}:${WA_RELAY_PORT}`, authTokenId: ep.authTokenId, isFna: ep.isFna });
        // Grupo: conectar TODOS os endpoints utilizaveis. Com um so, a eleicao do
        // servidor/peer pode cair no outro relay e a midia nunca volta (rtpRx=0).
        const relays = this.info.groupJid ? usable.slice(0, 4).map(toRelayCfg) : (chosen ? [toRelayCfg(chosen)] : []);
        if (relays.length === 0) {
            this.logger.error('no relay configs', { callId: this.info.callId });
            return;
        }
        this.logger.media('relay selected', {
            callId: this.info.callId,
            inbound,
            candidateCount: usable.length,
            chosen: relays[0].name,
            isFna: relays[0].isFna
        });
        if (this.selfSsrcJid) {
            this.sctpRelay.setStreamSsrcs(deriveWasmRelayStreamSsrcs(this.info.callId, this.selfSsrcJid));
            if (this.info.groupJid) {
                const slot = (c, id = this.selfSsrcJid) => generateSecureSsrc(this.info.callId, id, c);
                this.sctpRelay.setGroupMediaPlan?.({
                    audio: [slot(0), slot(1), slot(4)],
                    video: [slot(2), slot(3), slot(5)],
                    video2: [slot(2, this.selfSsrcJid + '_1'), slot(3, this.selfSsrcJid + '_1'), slot(5, this.selfSsrcJid + '_1')],
                    appdata: slot(6)
                });
            }
        }
        this.sctpRelay.setSsrc(this.selfSsrc);
        if (this.info.mediaType === CallMediaType.Video) {
            this.sctpRelay.setVideoSsrc(this.videoSsrc);
        }
        this.sctpRelay.setSubscriptionSsrcs?.(this.peerSsrcs);
        this.sctpRelay.setSubscriptionSsrc(this.peerSsrcs[0] ?? 0);
        try {
            await this.sctpRelay.configureRelays(relays);
            if (this.info.groupJid) {
                const connectedKeys = new Set(this.sctpRelay.getConnectedRelayKeys?.() || []);
                const elected = usable.filter((e) => connectedKeys.has(e.ip)).sort((a,b)=>(a.c2rRtt??Infinity)-(b.c2rRtt??Infinity))[0];
                if (elected) { this.electedRelayEndpoint = elected; this.info.electedRelayIdx = endpoints.indexOf(elected); this.logger.media('group relay elected', { callId: this.info.callId, electedRelayIdx: this.info.electedRelayIdx, connected: connectedKeys.size }); }
            }
            this.logger.debug('sctp relays configured', {
                callId: this.info.callId,
                connected: this.sctpRelay.getConnectedCount()
            });
        }
        catch (err) {
            this.logger.error('sctp relay error', {
                callId: this.info.callId,
                message: toError(err).message
            });
        }
    }
    startMediaFlow() {
        if (this.mediaFlowStarted) { this.audioEngine.startPlayback(); this.audioEngine.startCapture(); this.videoEngine.start(); return; }
        this.mediaStartedAtMs = Date.now();
        this.mediaFlowStarted = true;
        this.logger.warn('[DIAG] startMediaFlow entered', { callId: this.info.callId });
        this.resetEncodeState();
        this.audioEngine.startPlayback();
        this.audioEngine.startCapture();

        this.videoEngine.start();
    }
}

function RtpPacketHeader(data) { const parsed = RtpHeader.decode(data); return { parsed, size: parsed.size() }; }
