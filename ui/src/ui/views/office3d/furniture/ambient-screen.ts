/** Standby picture for screens without live data: nested gold loops on near-black. Pure canvas, shared by both furniture kits. */
export function paintAmbientScreen(x: CanvasRenderingContext2D, w: number, h: number): void {
  const bg = x.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w * 0.6);
  bg.addColorStop(0, "#1c1509");
  bg.addColorStop(1, "#070605");
  x.fillStyle = bg;
  x.fillRect(0, 0, w, h);
  x.lineWidth = Math.max(1, w / 260);
  for (let k = 0; k < 7; k++) {
    const a = w * (0.13 + k * 0.045);
    x.strokeStyle = `rgba(224,176,74,${(0.85 - k * 0.12).toFixed(2)})`;
    x.beginPath();
    for (let i = 0; i <= 120; i++) {
      const t = (i / 120) * Math.PI * 2;
      const d = 1 + Math.sin(t) ** 2;
      const px = w / 2 + (a * Math.cos(t)) / d;
      const py = h / 2 + (a * Math.sin(t) * Math.cos(t) * 1.25) / d;
      if (i) x.lineTo(px, py);
      else x.moveTo(px, py);
    }
    x.stroke();
  }
}
