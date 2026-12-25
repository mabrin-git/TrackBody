// The webcam, or a video file standing in for it.
export class Camera {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.url = null;
  }

  get running() { return !!(this.stream || this.url); }

  // Picks the remembered camera when it is still there.
  async start(id) {
    const wish = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera support'), { name: 'NotFoundError' });
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: id ? { ...wish, deviceId: { exact: id } } : wish });
    } catch (e) {
      if (!id || e.name !== 'OverconstrainedError') throw e;
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: wish });
    }
    this.stop();
    this.stream = stream;
    const [track] = stream.getVideoTracks();
    track.addEventListener('ended', () => { if (this.stream === stream) this.onlost?.(); });
    this.id = track.getSettings().deviceId;
    this.video.srcObject = stream;
    this.video.loop = false;
    await this.video.play();
  }

  async play(file) {
    this.stop();
    this.id = 'file';
    this.url = URL.createObjectURL(file);
    this.video.src = this.url;
    this.video.loop = true;
    try {
      await this.video.play();
    } catch (e) {
      this.stop();
      throw e;
    }
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.url) URL.revokeObjectURL(this.url);
    this.stream = this.url = null;
    this.video.pause();
    this.video.srcObject = null;
    this.video.removeAttribute('src');
  }

  async list() {
    const all = await navigator.mediaDevices?.enumerateDevices?.() ?? [];
    return all.filter((d) => d.kind === 'videoinput' && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label.replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '') || `Камера ${i + 1}` }));
  }
}
