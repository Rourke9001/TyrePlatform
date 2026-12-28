import "./Whole.css";

const LONGEST_KEPT_WHOLE = 18;

export function Whole({ children }: { children: string }) {
  const kept = children.length <= LONGEST_KEPT_WHOLE;
  return <span className={kept ? "tr-whole" : "tr-long"}>{children}</span>;
}
