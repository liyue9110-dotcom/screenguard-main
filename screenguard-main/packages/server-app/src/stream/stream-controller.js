const config = require('../utils/app-config');
const { StreamPusher } = require('./stream-pusher');
const { selectReachableRtmpOutputs } = require('../services/cloud-ingest.service');
const { getModuleLogger } = require('../utils/logger');

const logger = getModuleLogger('stream-controller');

const ALLOWED_RESOLUTION = new Set(['1280x720', '1920x1080']);
const ALLOWED_FPS = new Set([10, 15, 25]);
const ALLOWED_BITRATE = new Set([1000, 1500, 2000, 3000, 4000, 5000, 6000]);
const ALLOWED_ENCODERS = new Set(['auto', 'h264_nvenc', 'h264_amf', 'h264_qsv', 'libx264']);
// Max time we'll block start() waiting for NMS to release a leftover
// publisher session. 5s matches the user-facing "请等待 5 秒后再次点击
// 开始推流" hint surfaced on the previous "Conversion failed!" path.
const NMS_PUBLISHER_RELEASE_TIMEOUT_MS = 5000;
const NMS_PUBLISHER_POLL_INTERVAL_MS = 150;

class StreamController {
  constructor({ mediaRelay, onStatus }) {
    this.mediaRelay = mediaRelay;
    this.onStatus = onStatus;
    this.runtime = {
      state: 'stopped',
      source: {
        mode: 'screen',
        id: null,
        name: 'desktop',
        titleCandidates: [],
        region: null
      },
      config: {
        resolution: config.get('capture.defaultResolution'),
        fps: Number(config.get('capture.defaultFps')),
        bitrate: Number(config.get('capture.defaultBitrate'))
      },
      streaming: {
        encoder: config.has('streaming.encoder') ? config.get('streaming.encoder') : 'auto',
        hwaccel: config.has('streaming.hwaccel') ? config.get('streaming.hwaccel') : true,
        enableRecording: config.has('streaming.enableRecording') ? config.get('streaming.enableRecording') : false,
        recordingDir: config.has('streaming.recordingDir') ? config.get('streaming.recordingDir') : './recordings',
        recordingSegmentTime: config.has('streaming.recordingSegmentTime') ? config.get('streaming.recordingSegmentTime') : 600,
        outputs: config.has('streaming.outputs') ? config.get('streaming.outputs') : [{ type: 'local', enabled: true, channel: 'live/main' }],
        overlay: config.has('streaming.overlay') ? config.get('streaming.overlay') : { enabled: false },
        gpuType: 'unknown',
        activeEncoder: 'libx264',
        hwaccelEnabled: false,
        recordingEnabled: false
      },
      stats: {
        fps: 0,
        bitrateKbps: 0,
        droppedFrames: 0
      },
      startedAt: null,
      retry: 0,
      error: null
    };

    this.pusher = new StreamPusher({
      onConfig: (payload) => this._handleConfig(payload),
      onState: (payload) => this._handleState(payload),
      onStats: (payload) => this._handleStats(payload)
    });
  }

  _emit(extra = {}) {
    if (typeof this.onStatus === 'function') {
      this.onStatus({
        type: 'stream-runtime',
        runtime: this.getRuntime(),
        updatedAt: new Date().toISOString(),
        ...extra
      });
    }
  }

  _handleConfig(payload) {
    this.runtime.config = {
      resolution: payload.resolution,
      fps: Number(payload.fps),
      bitrate: Number(payload.bitrate)
    };
    this.runtime.source = {
      ...this.runtime.source,
      mode: payload.captureMode || this.runtime.source.mode,
      name: payload.sourceName || this.runtime.source.name,
      titleCandidates: Array.isArray(payload.sourceTitleCandidates)
        ? payload.sourceTitleCandidates
        : this.runtime.source.titleCandidates,
      region: payload.region || this.runtime.source.region
    };
    this.runtime.streaming = {
      ...this.runtime.streaming,
      gpuType: payload.gpuType || this.runtime.streaming.gpuType,
      activeEncoder: payload.encoder || this.runtime.streaming.activeEncoder,
      hwaccelEnabled: !!payload.hwaccelEnabled,
      recordingEnabled: !!payload.recordingEnabled
    };
    this.mediaRelay.setStreamInfo({
      ...this.runtime.config,
      captureMode: this.runtime.source.mode,
      sourceName: this.runtime.source.name,
      encoder: this.runtime.streaming.activeEncoder,
      gpuType: this.runtime.streaming.gpuType
    });
    this._emit({ reason: 'config-updated' });
  }

  _handleState(payload) {
    this.runtime.state = payload.state;
    this.runtime.retry = payload.retry || 0;
    this.runtime.error = payload.message || null;
    if (payload.state === 'streaming') this.runtime.startedAt = new Date().toISOString();
    if (payload.state === 'stopped') this.runtime.startedAt = null;
    this._emit({ reason: payload.state });
  }

  _handleStats(payload) {
    this.runtime.stats = {
      fps: Number(payload.fps || 0),
      bitrateKbps: Number(payload.bitrateKbps || 0),
      droppedFrames: Number(payload.droppedFrames || 0)
    };
    this._emit({ reason: 'stats-updated' });
  }

  setSource({ mode, id, name, titleCandidates }) {
    if (!['screen', 'region', 'app', 'window'].includes(mode)) {
      throw new Error('INVALID_CAPTURE_MODE');
    }
    this.runtime.source = {
      mode,
      id: id || null,
      name: name || (mode === 'screen' || mode === 'region' ? 'desktop' : ''),
      titleCandidates: Array.isArray(titleCandidates) ? titleCandidates : [],
      region: mode === 'region' ? this.runtime.source.region : null
    };
    this._emit({ reason: 'source-updated' });
    return this.runtime.source;
  }

  setRegion(region = null) {
    if (!region) {
      this.runtime.source.region = null;
      this._emit({ reason: 'region-cleared' });
      return this.runtime.source.region;
    }

    const x = Number(region.x);
    const y = Number(region.y);
    const width = Number(region.width);
    const height = Number(region.height);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
      throw new Error('INVALID_REGION');
    }

    this.runtime.source.region = { x: Math.floor(x), y: Math.floor(y), width: Math.floor(width), height: Math.floor(height) };
    this._emit({ reason: 'region-updated' });
    return this.runtime.source.region;
  }

  setConfig({ resolution, fps, bitrate }) {
    if (resolution && !ALLOWED_RESOLUTION.has(String(resolution))) {
      throw new Error('INVALID_RESOLUTION');
    }
    if (fps !== undefined && !ALLOWED_FPS.has(Number(fps))) {
      throw new Error('INVALID_FPS');
    }
    if (bitrate !== undefined && !ALLOWED_BITRATE.has(Number(bitrate))) {
      throw new Error('INVALID_BITRATE');
    }

    this.runtime.config = {
      resolution: resolution || this.runtime.config.resolution,
      fps: fps !== undefined ? Number(fps) : this.runtime.config.fps,
      bitrate: bitrate !== undefined ? Number(bitrate) : this.runtime.config.bitrate
    };
    this.mediaRelay.setStreamInfo({
      ...this.runtime.config,
      captureMode: this.runtime.source.mode,
      sourceName: this.runtime.source.name
    });
    this._emit({ reason: 'config-updated' });
    return this.runtime.config;
  }

  async start(override = {}) {
    const configPayload = this.setConfig({
      resolution: override.resolution,
      fps: override.fps,
      bitrate: override.bitrate
    });

    if (override.captureMode || override.sourceId || override.sourceName) {
      this.setSource({
        mode: override.captureMode || this.runtime.source.mode,
        id: override.sourceId || this.runtime.source.id,
        name: override.sourceName || this.runtime.source.name,
        titleCandidates: override.sourceTitleCandidates || this.runtime.source.titleCandidates
      });
    }
    if (override.region !== undefined) {
      this.setRegion(override.region);
    }

    if (this.mediaRelay && typeof this.mediaRelay.dropViewers === 'function') {
      this.mediaRelay.dropViewers('stream-restart');
    }

    // Wait for NodeMediaServer to fully release any leftover local
    // publisher session before we spawn a fresh ffmpeg. RTMP teardown
    // on Windows is async: the ffmpeg process can exit, the TCP socket
    // can close, but NMS's donePublish event (which actually frees the
    // /live/main channel) is fired only after a few hundred ms of
    // protocol cleanup. A fast stop→start chain otherwise hits
    // "Conversion failed!" because NMS rejects the new publisher.
    await this._waitForNmsRelease();

    const ingestSelection = await selectReachableRtmpOutputs(
      this.runtime.streaming.outputs,
      {
        fallbackPorts: config.has('cloud.ingestFallbackPorts')
          ? config.get('cloud.ingestFallbackPorts')
          : [443],
        timeoutMs: config.has('cloud.ingestProbeTimeoutMs')
          ? Number(config.get('cloud.ingestProbeTimeoutMs'))
          : 1500
      }
    );
    const activeIngest = ingestSelection.selections[0] || null;
    this.runtime.streaming.activeIngest = activeIngest;
    if (activeIngest) {
      logger.info('Cloud ingest endpoint selected', activeIngest);
    }
    this._emit({ reason: 'cloud-ingest-selected', cloudIngest: activeIngest });

    this.pusher.start({
      captureMode: this.runtime.source.mode,
      sourceId: this.runtime.source.id,
      sourceName: this.runtime.source.name,
      sourceTitleCandidates: this.runtime.source.titleCandidates,
      captureBackend: override.captureBackend,
      streamingOutputs: ingestSelection.outputs,
      region: this.runtime.source.region,
      ...configPayload
    });

    return this.getRuntime();
  }

  _waitForNmsRelease() {
    if (!this.mediaRelay || typeof this.mediaRelay.hasLocalPublisher !== 'function') {
      return Promise.resolve();
    }
    if (!this.mediaRelay.hasLocalPublisher()) {
      return Promise.resolve();
    }
    const start = Date.now();
    return new Promise((resolve) => {
      const tick = () => {
        let stillBusy = false;
        try {
          stillBusy = this.mediaRelay.hasLocalPublisher();
        } catch (_error) {
          stillBusy = false;
        }
        if (!stillBusy) return resolve();
        if (Date.now() - start >= NMS_PUBLISHER_RELEASE_TIMEOUT_MS) {
          // Give up after the timeout — the next stop() in the chain
          // will surface "Conversion failed!" to the operator and the
          // UI already tells them to wait 5s and click again. We'd
          // rather start (and let that hint appear) than block the
          // start button forever.
          return resolve();
        }
        setTimeout(tick, NMS_PUBLISHER_POLL_INTERVAL_MS);
      };
      tick();
    });
  }

  stop() {
    this.pusher.stop();
    return this.getRuntime();
  }

  setStreamingConfig({ encoder, hwaccel, enableRecording, outputs, overlay, recordingSegmentTime }) {
    if (encoder !== undefined && !ALLOWED_ENCODERS.has(String(encoder))) {
      throw new Error('INVALID_ENCODER');
    }
    this.runtime.streaming = {
      ...this.runtime.streaming,
      encoder: encoder !== undefined ? String(encoder) : this.runtime.streaming.encoder,
      hwaccel: hwaccel !== undefined ? !!hwaccel : this.runtime.streaming.hwaccel,
      enableRecording: enableRecording !== undefined ? !!enableRecording : this.runtime.streaming.enableRecording,
      recordingSegmentTime: recordingSegmentTime !== undefined ? Number(recordingSegmentTime) : this.runtime.streaming.recordingSegmentTime,
      outputs: Array.isArray(outputs) ? outputs : this.runtime.streaming.outputs,
      overlay: overlay !== undefined ? overlay : this.runtime.streaming.overlay
    };
    this._emit({ reason: 'streaming-config-updated' });
    return this.runtime.streaming;
  }

  setOverlayConfig(overlay) {
    this.runtime.streaming.overlay = {
      ...this.runtime.streaming.overlay,
      ...overlay
    };
    this._emit({ reason: 'overlay-updated' });
    return this.runtime.streaming.overlay;
  }

  addOutput(output) {
    if (!output || !output.type) throw new Error('INVALID_OUTPUT');
    this.runtime.streaming.outputs = [...(this.runtime.streaming.outputs || []), output];
    this._emit({ reason: 'output-added' });
    return this.runtime.streaming.outputs;
  }

  removeOutput(index) {
    const outputs = [...(this.runtime.streaming.outputs || [])];
    if (index < 0 || index >= outputs.length) throw new Error('INVALID_OUTPUT_INDEX');
    outputs.splice(index, 1);
    this.runtime.streaming.outputs = outputs;
    this._emit({ reason: 'output-removed' });
    return this.runtime.streaming.outputs;
  }

  getRuntime() {
    return {
      state: this.runtime.state,
      source: { ...this.runtime.source },
      config: { ...this.runtime.config },
      streaming: { ...this.runtime.streaming },
      stats: { ...this.runtime.stats },
      startedAt: this.runtime.startedAt,
      retry: this.runtime.retry,
      error: this.runtime.error
    };
  }

  getOptions() {
    return {
      resolutions: Array.from(ALLOWED_RESOLUTION),
      fps: Array.from(ALLOWED_FPS),
      bitrates: Array.from(ALLOWED_BITRATE),
      encoders: Array.from(ALLOWED_ENCODERS)
    };
  }

  shutdown() {
    this.stop();
  }
}

module.exports = StreamController;
