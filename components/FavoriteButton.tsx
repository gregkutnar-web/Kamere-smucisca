import { useEffect, useRef, useState, type MouseEvent } from "react";
import { IconHeart } from "./icons";

type Props = { favorite: boolean; name: string; onToggle: () => void; className?: string };

export function FavoriteButton({ favorite, name, onToggle, className = "" }: Props) {
  const [pop, setPop] = useState(0);
  return (
    <button
      type="button"
      className={"card-favorite " + className + (favorite ? " on" : "")}
      aria-pressed={favorite}
      aria-label={favorite ? "Odstrani iz priljubljenih: " + name : "Dodaj med priljubljene: " + name}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();
        setPop((n) => n + 1);
        onToggle();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <span className="card-favorite-bg">
        <span key={pop} className={"card-favorite-icon" + (pop ? " pop" : "")} onAnimationEnd={() => setPop(0)}>
          <IconHeart filled={favorite} />
        </span>
      </span>
    </button>
  );
}

export function TopFavoriteButton(props: Props) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    const li = anchor.current?.parentElement;
    const thumb = li?.querySelector<HTMLElement>(".t10-thumb");
    if (!li || !thumb) return;
    const update = () => {
      const a = li.getBoundingClientRect();
      const b = thumb.getBoundingClientRect();
      setPosition({ top: b.top - a.top, left: b.right - a.left - 44 });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(li);
    observer.observe(thumb);
    return () => observer.disconnect();
  }, []);
  return (
    <span ref={anchor} className="t10-favorite-anchor" style={position ?? { visibility: "hidden" }}>
      <FavoriteButton {...props} className="card-favorite-small" />
    </span>
  );
}
