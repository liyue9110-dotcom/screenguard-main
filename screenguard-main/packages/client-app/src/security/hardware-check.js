async function checkHardware() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const hasAudioOutput = devices.some((d) => d.kind === 'audiooutput' && d.deviceId !== '');
  const hasAudioInput = devices.some((d) => d.kind === 'audioinput' && d.deviceId !== '');
  const hasVideoInput = devices.some((d) => d.kind === 'videoinput' && d.deviceId !== '');

  return {
    speaker: hasAudioOutput,
    microphone: hasAudioInput,
    camera: hasVideoInput,
    allPassed: hasAudioOutput && hasAudioInput && hasVideoInput
  };
}

module.exports = { checkHardware };
