import { execFile, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { createNoopLogger } from '../shim/core.js';
import { toBytesView, toError } from '../shim/util.js';
import { TEXT_DECODER } from '../bytes.js';
import { DEFAULT_VIDEO_CONFIG } from '../types.js';
import { auHasIDR } from './h264.js';
const FFMPEG_BIN = 'ffmpeg';
const MAX_STDERR_CHARS = 16 * 1024;

const MAX_PENDING_BYTES = 8 * 1024 * 1024;
const ffmpegProbeCache = new Map();
function probeBinary(bin) {
    return new Promise((resolve) => {
        execFile(bin, ['-version'], { timeout: 5_000 }, (err) => resolve(!err));
    });
}
async function hasFfmpeg(bin) {
    let available = ffmpegProbeCache.get(bin);
    if (available === undefined) {
        available = await probeBinary(bin);
        if (available)
            ffmpegProbeCache.set(bin, available);
    }
    return available;
}
function startCodeLen(data, offset) {
    if (offset + 3 < data.length &&
        data[offset] === 0 && data[offset + 1] === 0 && data[offset + 2] === 0 && data[offset + 3] === 1) {
        return 4;
    }
    if (offset + 2 < data.length && data[offset] === 0 && data[offset + 1] === 0 && data[offset + 2] === 1) {
        return 3;
    }
    return 0;
}

function pickH264Level(width, height, frameRate) {
    const mbs = Math.ceil(width / 16) * Math.ceil(height / 16);
    const mbps = mbs * frameRate;
    if (mbs <= 1620 && mbps <= 40500) return '3.0';
    if (mbs <= 3600 && mbps <= 108000) return '3.1';
    if (mbs <= 5120 && mbps <= 216000) return '3.2';
    return '4.0';
}
const alignEven = (n) => Math.max(16, Math.round(n / 2) * 2);

export class WaVideoEngine {
    logger;
    videoSender = null;
    proc = null;
    width;
    height;
    frameRate;
    frameDurationMs;
    running = false;
    pending = new Uint8Array(0);
    accessUnitsSent = 0;
    videoPath = null;
    waitingForKeyFrame = true;
    auQueue = [];
    paceTimer = null;
    nextEmitAt = 0;
    auDropped = 0;
    currentBitrateKbps = 0;
    // Adaptativo: fila/drop altos no aparelho = encoder (Termux) ou uplink
    // nao acompanha. Desce de tier (fps/bitrate/resolucao) reiniciando o
    // ffmpeg no ponto atual do video; sobe devagar apos periodo limpo.
    tier = 0;
    adaptTimer = null;
    lastAdaptAt = 0;
    lastDroppedSeen = 0;
    cleanSince = 0;
    congestionLevel = 0;
    emittedSeconds = 0;
    seekOffsetSec = 0;
    manualTier = null;
    bitrateCapKbps = null;

    sourceKind = null;
    constructor(config = {}) {
        const c = { ...DEFAULT_VIDEO_CONFIG, ...config };
        this.logger = config.logger ?? createNoopLogger();
        this.width = c.width;
        this.height = c.height;
        this.frameRate = c.frameRate;
        this.frameDurationMs = 1000 / this.frameRate;
    }
    setVideoSender(sender) {
        this.videoSender = sender;
    }
    isRunning() {
        return this.running;
    }
    hasSource() {
        return this.sourceKind !== null;
    }

    async loadVideoFile(videoPath) {
        this.logger.debug('loading video file', { videoPath });
        try {
            await access(videoPath);
        }
        catch {
            throw new Error(`File not found: ${videoPath}`);
        }
        if (!(await hasFfmpeg(FFMPEG_BIN))) {
            throw new Error('ffmpeg not found on PATH (install ffmpeg to load video files)');
        }
        this.videoPath = videoPath;
        this.sourceKind = 'file';
    }

    async loadBlankSource() {
        if (!(await hasFfmpeg(FFMPEG_BIN))) {
            throw new Error('ffmpeg not found on PATH (install ffmpeg for the black-screen video fallback)');
        }
        this.sourceKind = 'blank';
    }

    tierParams() {
        const tiers = [
            { scale: 1, fps: Math.min(this.frameRate, 24), kbpsCap: 900 },
            { scale: 0.75, fps: Math.min(this.frameRate, 24), kbpsCap: 650 },
            { scale: 0.75, fps: Math.min(this.frameRate, 20), kbpsCap: 500 },
            { scale: 0.5, fps: Math.min(this.frameRate, 20), kbpsCap: 350 }
        ];
        const idx = this.manualTier != null ? this.manualTier : this.tier;
        return tiers[Math.max(0, Math.min(idx, tiers.length - 1))];
    }
    get currentFps() { return this.tierParams().fps; }
    reportCongestion(level) { this.congestionLevel = Math.max(this.congestionLevel, level || 0); }
    adaptTick() {
        if (!this.running) return;
        const now = Date.now();
        const dropDelta = this.auDropped - this.lastDroppedSeen;
        this.lastDroppedSeen = this.auDropped;
        const queue = this.auQueue.length;
        const congested = queue >= 8 || dropDelta >= 6 || this.congestionLevel > 0;
        this.congestionLevel = 0;
        if (congested) {
            this.cleanSince = 0;
            if (this.tier < 3 && now - this.lastAdaptAt >= 8000) {
                this.tier++;
                this.lastAdaptAt = now;
                this.logger.warn('[DIAG] video adaptativo descendo tier', { tier: this.tier, queue, dropDelta });
                this.restartEncoder();
            }
            return;
        }
        if (queue <= 2 && dropDelta === 0) {
            if (!this.cleanSince) this.cleanSince = now;
            else if (this.tier > 0 && now - this.cleanSince >= 30000 && now - this.lastAdaptAt >= 30000) {
                this.tier--;
                this.lastAdaptAt = now;
                this.cleanSince = now;
                this.logger.warn('[DIAG] video adaptativo subindo tier', { tier: this.tier });
                this.restartEncoder();
            }
        } else this.cleanSince = 0;
    }
    getPositionSec() {
        return this.seekOffsetSec + this.emittedSeconds;
    }
    // Reinicia o encoder no ponto atual (ou no seek pedido), preservando
    // tier/qualidade. Antes o restart zerava tier e posicao.
    restartEncoder(atSec) {
        if (!this.sourceKind) return false;
        this.seekOffsetSec = atSec != null ? Math.max(0, Number(atSec) || 0) : this.getPositionSec();
        this.emittedSeconds = 0;
        const proc = this.proc;
        this.proc = null;
        this._deliberateStop = true;
        if (this.paceTimer) { clearTimeout(this.paceTimer); this.paceTimer = null; }
        if (this.adaptTimer) { clearInterval(this.adaptTimer); this.adaptTimer = null; }
        this.cleanSince = 0; this.lastDroppedSeen = 0;
        this.auQueue = [];
        this.pending = new Uint8Array(0);
        try { proc?.kill('SIGKILL'); } catch {}
        this.start();
        return true;
    }
    seekTo(sec) {
        if (!this.sourceKind || this.sourceKind === 'blank') return null;
        const target = Math.max(0, Number(sec) || 0);
        return this.restartEncoder(target) ? target : null;
    }
    setQuality(tier) {
        if (tier == null || tier === 'auto') { this.manualTier = null; }
        else {
            const t = Math.round(Number(tier));
            if (!Number.isFinite(t) || t < 0 || t > 3) return undefined;
            this.manualTier = t;
        }
        if (this.running) this.restartEncoder();
        return this.manualTier;
    }
    setBitrateKbps(kbps) {
        if (kbps == null || kbps === 'auto') { this.bitrateCapKbps = null; }
        else {
            const k = Math.round(Number(kbps));
            if (!Number.isFinite(k) || k < 100 || k > 2000) return undefined;
            this.bitrateCapKbps = k;
        }
        if (this.running) this.restartEncoder();
        return this.bitrateCapKbps;
    }
    reconnectMedia() {
        return this.restartEncoder();
    }
    mediaState() {
        return {
            positionSec: this.getPositionSec(),
            tier: this.manualTier != null ? this.manualTier : this.tier,
            manualTier: this.manualTier,
            bitrateKbps: this.currentBitrateKbps,
            bitrateCapKbps: this.bitrateCapKbps,
            fps: this.currentFps,
            running: this.running,
            dropped: this.auDropped
        };
    }
    start() {
        if (!this.sourceKind || this.proc)
            return;
        const tp = this.tierParams();
        const fps = tp.fps;
        this.frameDurationMs = 1000 / fps;
        const outW = alignEven(this.width * tp.scale);
        const outH = alignEven(this.height * tp.scale);
        const scaleFilter = `scale=${outW}:${outH}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${outW}:${outH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}:round=near`;
        const keyframeIntervalFrames = Math.max(1, Math.round(fps * 2));
        const cap = this.bitrateCapKbps != null ? Math.min(tp.kbpsCap, this.bitrateCapKbps) : tp.kbpsCap;
        const targetBitrateKbps = Math.max(200, Math.min(cap, Math.round((outW * outH * fps) / 1000 * 0.11)));
        const bufsizeKbps = Math.max(100, Math.round(targetBitrateKbps * 0.5));
        const level = pickH264Level(outW, outH, fps);
        const seekArgs = this.seekOffsetSec > 1 ? ['-ss', this.seekOffsetSec.toFixed(2)] : [];
        const inputArgs = this.sourceKind === 'blank'
            ? ['-f', 'lavfi', '-re', '-i', `color=c=black:s=${outW}x${outH}:r=${fps}`]
            : [...seekArgs, '-stream_loop', '-1', '-re', '-i', this.videoPath];

        const args = [
            '-hide_banner', '-loglevel', 'error',
            ...inputArgs,
            '-an',
            '-vf', scaleFilter,
            '-r', String(fps),
            '-c:v', 'libx264',
            '-threads', '2',
            '-profile:v', 'baseline',
            '-level', level,
            '-preset', 'veryfast',
            '-tune', 'zerolatency',
            '-pix_fmt', 'yuv420p',
            '-bf', '0',
            '-b:v', `${targetBitrateKbps}k`,
            '-maxrate', `${targetBitrateKbps}k`,
            '-bufsize', `${bufsizeKbps}k`,
            '-x264-params', `aud=1:repeat-headers=1:force-cfr=1:keyint=${keyframeIntervalFrames}:min-keyint=${keyframeIntervalFrames}:scenecut=0:rc-lookahead=0:sync-lookahead=0:open-gop=0:ref=1`,
            '-f', 'h264',
            'pipe:1'
        ];
        const proc = spawn(FFMPEG_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        this.proc = proc;
        this.pending = new Uint8Array(0);
        this.accessUnitsSent = 0;
        this.waitingForKeyFrame = true;
        this.auQueue = [];
        this.auDropped = 0;
        this.nextEmitAt = 0;
        this.currentBitrateKbps = targetBitrateKbps;
        this.running = true;
        this._deliberateStop = false;
        this.logger.warn('[DIAG] ffmpeg video process started', {
            pid: proc.pid, frameRate: fps, width: outW, height: outH, level, bitrateKbps: targetBitrateKbps, tier: this.tier
        });
        let stderr = '';
        proc.stdout?.on('data', (chunk) => {
            try {
                this.onData(toBytesView(chunk));
            }
            catch (err) {
                this.logger.error('video stream parse error', { message: toError(err).message });
            }
        });
        proc.stderr?.on('data', (chunk) => {
            stderr = (stderr + TEXT_DECODER.decode(chunk)).slice(-MAX_STDERR_CHARS);
        });
        proc.on('error', (err) => {
            this.logger.error('ffmpeg video process error', { message: err.message });
            this.running = false;
        });
        proc.on('close', (code) => {
            if (this.proc === proc)
                this.proc = null;
            this.running = false;
            if (code !== 0 && code !== null) {
                this.logger.error('ffmpeg video process exited unexpectedly', { code, stderr: stderr.trim() });
            }
            if (!this._deliberateStop && this.sourceKind) {
                const now = Date.now();
                if (!this._restartWindowStartedAt || now - this._restartWindowStartedAt > 60_000) {
                    this._restartWindowStartedAt = now;
                    this._restartCount = 0;
                }
                this._restartCount = (this._restartCount ?? 0) + 1;
                if (this._restartCount > 5) {
                    this.logger.error('video encoder crash-looped, giving up on auto-restart', {
                        source: this.sourceKind, videoPath: this.videoPath, restartCount: this._restartCount
                    });
                    return;
                }
                this.logger.error('restarting video encoder after unexpected exit', {
                    source: this.sourceKind, videoPath: this.videoPath, restartCount: this._restartCount
                });
                this.start();
            }
        });
        if (!this.adaptTimer) {
            this.adaptTimer = setInterval(() => this.adaptTick(), 2000);
            this.adaptTimer.unref?.();
        }
        this.logger.media('video source starting', {
            source: this.sourceKind, videoPath: this.videoPath, width: this.width, height: this.height, fps: this.frameRate
        });
    }

    onData(chunk) {
        const merged = new Uint8Array(this.pending.length + chunk.length);
        merged.set(this.pending, 0);
        merged.set(chunk, this.pending.length);
        this.pending = merged;
        if (this.pending.length > MAX_PENDING_BYTES) {
            this.logger.debug('video pending buffer exceeded cap without a second AUD, dropping', {
                bytes: this.pending.length
            });
            this.pending = new Uint8Array(0);
            return;
        }
        const audPositions = [];
        let i = 0;
        const data = this.pending;
        while (i < data.length) {
            const sc = startCodeLen(data, i);
            if (sc > 0) {
                const naluStart = i + sc;
                if (naluStart < data.length && (data[naluStart] & 0x1f) === 9) {
                    audPositions.push(i);
                }
                i += sc;
                continue;
            }
            i++;
        }
        if (audPositions.length < 2)
            return;
        for (let k = 0; k < audPositions.length - 1; k++) {
            this.auQueue.push(data.slice(audPositions[k], audPositions[k + 1]));
        }
        this.schedulePacing();
        this.pending = data.slice(audPositions[audPositions.length - 1]);
    }

    schedulePacing() {
        if (this.paceTimer || !this.running || this.auQueue.length === 0)
            return;
        const delay = Math.max(0, this.nextEmitAt - Date.now());
        this.paceTimer = setTimeout(() => {
            this.paceTimer = null;
            this.emitNextPaced();
        }, delay);
        this.paceTimer.unref?.();
    }
    emitNextPaced() {
        if (!this.running) {
            this.auQueue = [];
            return;
        }
        // Backlog grande = encoder recuperando atraso: despejar tudo de uma
        // vez estoura o relay e congela no aparelho. Pula pro IDR mais novo.
        if (this.auQueue.length > 15) {
            let lastIdr = -1;
            for (let i = this.auQueue.length - 1; i >= 0; i--) {
                if (auHasIDR(this.auQueue[i])) { lastIdr = i; break; }
            }
            if (lastIdr > 0) {
                this.auDropped += lastIdr;
                this.auQueue = this.auQueue.slice(lastIdr);
                this.waitingForKeyFrame = true;
            }
            else if (lastIdr === -1) {
                this.auDropped += this.auQueue.length;
                this.auQueue = [];
                this.waitingForKeyFrame = true;
                return;
            }
        }
        const au = this.auQueue.shift();
        if (!au)
            return;
        const now = Date.now();
        const drain = this.auQueue.length >= 8 ? 0.55 : this.auQueue.length >= 4 ? 0.75 : 1;
        this.nextEmitAt = Math.max(now, this.nextEmitAt) + this.frameDurationMs * drain;
        this.emittedSeconds += this.frameDurationMs / 1000;
        this.emitAccessUnit(au);
        this.schedulePacing();
    }
    emitAccessUnit(au) {
        if (this.waitingForKeyFrame) {
            if (!auHasIDR(au))
                return;
            this.waitingForKeyFrame = false;
        }
        this.accessUnitsSent++;
        if (this.videoSender) {
            try {
                this.videoSender.sendCapturedVideoAU(au, this.frameDurationMs);
            }
            catch (err) {
                this.logger.trace('captured video send failed', { message: toError(err).message });
            }
        }
        if (this.accessUnitsSent === 1 || this.accessUnitsSent % 300 === 0) {
            this.logger.trace('video access unit emitted', {
                count: this.accessUnitsSent, bytes: au.length
            });
        }
    }

    stop({ keepSource = false } = {}) {
        this._deliberateStop = true;
        this.running = false;
        if (this.proc) {
            this.logger.warn('[DIAG] ffmpeg video process stopping', { pid: this.proc.pid });
            try {
                this.proc.kill('SIGKILL');
            }
            catch (err) {
                this.logger.trace('ffmpeg video kill failed', { message: toError(err).message });
            }
            this.proc = null;
        }
        this.pending = new Uint8Array(0);
        this.auQueue = [];
        this.nextEmitAt = 0;
        if (this.paceTimer) { clearTimeout(this.paceTimer); this.paceTimer = null; }
        if (this.adaptTimer) { clearInterval(this.adaptTimer); this.adaptTimer = null; }
        this.tier = 0; this.emittedSeconds = 0; this.seekOffsetSec = 0; this.cleanSince = 0; this.lastDroppedSeen = 0;
        if (!keepSource) {
            this.videoPath = null;
            this.sourceKind = null;
        }
    }
}
