class VoiceManager {
  constructor(iceServers = [{ urls: 'stun:stun.l.google.com:19302' }]) {
    this.iceServers = iceServers;
    this.pc = null;
  }

  createPeer() {
    this.pc = new RTCPeerConnection({ iceServers: this.iceServers });
    return this.pc;
  }

  close() {
    if (this.pc) this.pc.close();
    this.pc = null;
  }
}

module.exports = {
  VoiceManager
};
