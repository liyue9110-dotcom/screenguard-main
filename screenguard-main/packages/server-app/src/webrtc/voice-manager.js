class VoiceManager {
  constructor({ iceServers }) {
    this.iceServers = iceServers;
    this.peer = null;
  }

  createPeer() {
    this.peer = new RTCPeerConnection({ iceServers: this.iceServers });
    return this.peer;
  }

  close() {
    if (this.peer) this.peer.close();
    this.peer = null;
  }
}

module.exports = {
  VoiceManager
};
