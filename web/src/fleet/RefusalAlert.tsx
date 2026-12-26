import { refusalMessage, type RefusalWording } from "../api/refusal";

export function RefusalAlert(
  props: { error: unknown; wording: RefusalWording } | { message: string },
) {
  const text = "message" in props ? props.message : errorText(props.error, props.wording);
  if (text === "") return null;
  return <p role="alert">{text}</p>;
}

function errorText(error: unknown, wording: RefusalWording): string {
  return error === null ? "" : refusalMessage(error, wording);
}
