module.exports = {
  create({ mediaElement, url }) {
    if (!globalThis.flvjs || !globalThis.flvjs.isSupported()) {
      throw new Error('FLV_NOT_SUPPORTED');
    }
    const player = globalThis.flvjs.createPlayer({ type: 'flv', url });
    player.attachMediaElement(mediaElement);
    player.load();
    player.play().catch(() => {});
    return player;
  }
};
