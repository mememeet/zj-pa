import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { Camera, CarFront, Mountain, Move, Sofa } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Facts } from "./Facts";
import elephant from "./xiaoan.png";

export function HomeMap({ enter }: { enter: () => void }) {
  const { t } = useLingui();
  const [camera, setCamera] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("soulmate.map") || '{"x":0,"y":0}');
      return {
        x: Number.isFinite(saved?.x) ? Math.max(-48, Math.min(48, saved.x)) : 0,
        y: Number.isFinite(saved?.y) ? Math.max(-48, Math.min(48, saved.y)) : 0,
      };
    } catch {
      return { x: 0, y: 0 };
    }
  });
  const [hint, setHint] = useState(!localStorage.getItem("soulmate.map.explored"));
  const pointer = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(
    null,
  );
  const dragged = useRef(false);
  const clamp = (n: number) => Math.max(-48, Math.min(48, n));
  useEffect(() => {
    localStorage.setItem("soulmate.map", JSON.stringify(camera));
  }, [camera]);
  const finish = () => {
    pointer.current = null;
  };
  return (
    <section className="sm-home">
      <header>
        <h1>Soulmate</h1>
        <p>{t`智能体地图`}</p>
      </header>
      <section
        className="sm-map-viewport"
        aria-label={t`智能体地图，轻拖探索`}
        onKeyDown={(event) => {
          const delta: Record<string, [number, number]> = {
            ArrowLeft: [-12, 0],
            ArrowRight: [12, 0],
            ArrowUp: [0, -12],
            ArrowDown: [0, 12],
          };
          if (event.key === "Home") {
            setCamera({ x: 0, y: 0 });
            event.preventDefault();
          }
          if (delta[event.key]) {
            event.preventDefault();
            const [x, y] = delta[event.key]!;
            setCamera((c) => ({ x: clamp(c.x + x), y: clamp(c.y + y) }));
          }
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          dragged.current = false;
          pointer.current = {
            x: event.clientX,
            y: event.clientY,
            ox: camera.x,
            oy: camera.y,
            moved: false,
          };
        }}
        onPointerMove={(event) => {
          const p = pointer.current;
          if (!p) return;
          const dx = event.clientX - p.x,
            dy = event.clientY - p.y;
          if (Math.hypot(dx, dy) > 7) {
            p.moved = true;
            dragged.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            setHint(false);
            localStorage.setItem("soulmate.map.explored", "1");
          }
          if (p.moved) setCamera({ x: clamp(p.ox + dx * 0.6), y: clamp(p.oy + dy * 0.6) });
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onWheel={(event) =>
          setCamera((c) => ({
            x: clamp(c.x - event.deltaX * 0.2),
            y: clamp(c.y - event.deltaY * 0.2),
          }))
        }
      >
        <div className="sm-map" style={{ transform: `translate(${camera.x}px,${camera.y}px)` }}>
          <div className="sm-region sm-digital">
            <strong>{t`二手数码`}</strong>
            <small>
              <Facts values={[t`手机`, t`相机`]} />
            </small>
            <Camera />
          </div>
          <div className="sm-region sm-furniture">
            <strong>{t`二手家具`}</strong>
            <small>
              <Facts values={[t`桌椅`, t`沙发`]} />
            </small>
            <Sofa />
          </div>
          <div className="sm-region sm-outdoor">
            <strong>{t`运动户外`}</strong>
            <small>
              <Facts values={[t`骑行`, t`露营`]} />
            </small>
            <Mountain />
          </div>
          <div className="sm-region sm-car">
            <strong>{t`二手车`}</strong>
            <small>
              <Facts values={[t`选车`, t`估价`]} />
            </small>
            <CarFront />
          </div>
          <div className="sm-anjia">
            <div className="sm-anjia-title">
              <h2>{t`安家`}</h2>
              <p>
                <Facts values={[t`小安`, t`买房、卖房与带看`]} />
              </p>
            </div>
            <span className="sm-map-lines" />
            <img src={elephant} alt="" draggable={false} />
            <Button
              size="lg"
              className="sm-enter"
              aria-description={t`方向键轻移地图，Home 键复位，回车进入对话`}
              onClick={() => {
                if (!dragged.current) enter();
              }}
            >
              {t`进入对话`}
              <span aria-hidden>›</span>
            </Button>
          </div>
        </div>
      </section>
      {hint && (
        <p className="sm-map-hint">
          <Move size={16} />
          {t`轻拖探索`}
        </p>
      )}
    </section>
  );
}
