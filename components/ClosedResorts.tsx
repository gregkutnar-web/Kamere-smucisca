import { closedResortNotice, type ClosedResort } from "@/lib/closed-resorts";

export function ClosedResorts({ items, inline = false }: { items: ClosedResort[]; inline?: boolean }) {
  if (!items.length) return null;
  return (
    <div className={"closed-resorts" + (inline ? " closed-resorts-inline" : "")} role="status">
      {items.map((item) => (
        <div className="closed-resort" key={item.id}>
          <strong>{closedResortNotice(item)}</strong>
          <span>{item.note}</span>
        </div>
      ))}
    </div>
  );
}
