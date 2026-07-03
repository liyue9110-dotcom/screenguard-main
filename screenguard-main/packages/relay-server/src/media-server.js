const NodeMediaServer = require("node-media-server");
const config = require("./utils/app-config");
const { Channel } = require("./models");
const { getChannelIdFromStreamPath } = require("./utils/stream-path");

class MediaRelay {
  constructor(authService) {
    this.authService = authService;
    this.activeChannels = new Map();
    this.offlineTimers = new Map();
    this.nms = new NodeMediaServer({
      rtmp: {
        port: config.get("server.rtmpPort"),
        chunk_size: 60000,
        gop_cache: true,
        ping: 30,
        ping_timeout: 60
      },
      http: {
        port: config.get("server.httpFlvPort"),
        allow_origin: "*",
        mediaroot: "./media"
      }
    });
    this._bindEvents();
  }

  _reject(id) {
    const session = this.nms.getSession(id);
    if (session) session.reject();
  }

  async _setChannelStatus(channelId, status) {
    const row = await Channel.findByPk(channelId);
    if (!row) return;
    await row.update({ status });
  }

  _bindEvents() {
    this.nms.on("prePublish", async (id, streamPath, args) => {
      const channelId = getChannelIdFromStreamPath(streamPath);
      const token = args?.token;

      if (!channelId) {
        this._reject(id);
        return;
      }

      const verified = this.authService.verifyPublishToken(token, channelId);
      if (!verified.ok) {
        // eslint-disable-next-line no-console
        console.warn(`[prePublish] Reject channel_${channelId}: ${verified.reason}`);
        this._reject(id);
      }
    });

    this.nms.on("postPublish", async (_id, streamPath) => {
      const channelId = getChannelIdFromStreamPath(streamPath);
      if (!channelId) return;
      if (this.offlineTimers.has(channelId)) {
        clearTimeout(this.offlineTimers.get(channelId));
        this.offlineTimers.delete(channelId);
      }
      this.activeChannels.set(String(channelId), {
        status: "streaming",
        startTime: Date.now()
      });
      await this._setChannelStatus(channelId, "streaming");
      // eslint-disable-next-line no-console
      console.info(`[postPublish] channel_${channelId} streaming`);
    });

    this.nms.on("donePublish", async (_id, streamPath) => {
      const channelId = getChannelIdFromStreamPath(streamPath);
      if (!channelId) return;

      this.activeChannels.delete(String(channelId));
      const timer = setTimeout(async () => {
        await this._setChannelStatus(channelId, "stopped");
        this.offlineTimers.delete(channelId);
        // eslint-disable-next-line no-console
        console.info(`[donePublish] channel_${channelId} stopped`);
      }, 10000);
      this.offlineTimers.set(channelId, timer);
    });

    this.nms.on("prePlay", (id, streamPath, args) => {
      const channelId = getChannelIdFromStreamPath(streamPath);
      const token = args?.token;
      if (!channelId) {
        this._reject(id);
        return;
      }

      const verified = this.authService.verifyPlayToken(token, channelId);
      if (!verified.ok) {
        // eslint-disable-next-line no-console
        console.warn(`[prePlay] Reject channel_${channelId}: ${verified.reason}`);
        this._reject(id);
      }
    });

    this.nms.on("postPlay", (_id, streamPath) => {
      const channelId = getChannelIdFromStreamPath(streamPath);
      if (!channelId) return;
      // eslint-disable-next-line no-console
      console.info(`[postPlay] channel_${channelId} viewer connected`);
    });

    this.nms.on("donePlay", (_id, streamPath) => {
      const channelId = getChannelIdFromStreamPath(streamPath);
      if (!channelId) return;
      // eslint-disable-next-line no-console
      console.info(`[donePlay] channel_${channelId} viewer disconnected`);
    });
  }

  start() {
    this.nms.run();
  }

  getActiveChannels() {
    return Array.from(this.activeChannels.entries()).map(([channelId, payload]) => ({
      channelId,
      ...payload
    }));
  }
}

module.exports = MediaRelay;
