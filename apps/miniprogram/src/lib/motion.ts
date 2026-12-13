import { design } from "../design/tokens";
export const motion = design.motion;
export function rubberBand(value: number, limit: number) {
  const beyond = Math.abs(value) - limit;
  return beyond <= 0 ? value : Math.sign(value) * (limit + (beyond * 0.22) / (1 + beyond / 100));
}
export function shouldDismiss(offset: number, velocity: number) {
  return offset > 100 || (velocity > 0.55 && offset > 24);
}
export class Spring {
  value = 0;
  velocity = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
  to(target: number, render: (value: number) => void, done = () => {}, velocity = this.velocity) {
    this.stop();
    this.velocity = velocity;
    let last = Date.now();
    const frame = () => {
      const now = Date.now(),
        dt = Math.min((now - last) / 1000, 0.032);
      last = now;
      this.velocity += (-360 * (this.value - target) - 36 * this.velocity) * dt;
      this.value += this.velocity * dt;
      if (Math.abs(this.value - target) < 0.35 && Math.abs(this.velocity) < 2) {
        this.value = target;
        this.velocity = 0;
        render(target);
        done();
        return;
      }
      render(this.value);
      this.timer = setTimeout(frame, 16);
    };
    this.timer = setTimeout(frame, 16);
  }
}
