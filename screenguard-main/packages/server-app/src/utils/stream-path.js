function getChannelIdFromStreamPath(streamPath = "") {
  const match = /^\/live\/channel_(.+)$/.exec(streamPath);
  if (!match) return null;
  return match[1];
}

module.exports = {
  getChannelIdFromStreamPath
};
