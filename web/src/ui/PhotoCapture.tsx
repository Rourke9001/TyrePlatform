import { useRef, type HTMLAttributes, type ReactNode, type Ref } from "react";

import { cx } from "./cx";
import { Icon, type IconGlyph } from "./Icon";
import { CameraIcon } from "./icons/Camera";
import { CloseIcon } from "./icons/Close";
import { CloudCheckIcon } from "./icons/CloudCheck";
import { CloudUpIcon } from "./icons/CloudUp";
import { CriticalIcon } from "./icons/Critical";
import { DeviceIcon } from "./icons/Device";
import { TyreIcon } from "./icons/Tyre";
import { WifiIcon } from "./icons/Wifi";
import "./PhotoCapture.css";

export type PhotoState = "saved" | "oldTyre" | "waiting" | "sending" | "sent" | "failed";

export interface Photo {
  id: string;
  src: string;
  state: PhotoState;
}

export interface PhotoCaptureProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  photos: readonly Photo[];
  onAdd: (file: File) => void;
  onRemove?: (id: string) => void;
  required?: boolean;
  reason?: ReactNode;
  subject: string;
  max?: number;
  storageLow?: boolean;
  onBeforeCameraOpen?: () => void;
}

const PHOTO_STATE: Record<PhotoState, { glyph: IconGlyph; label: string }> = {
  saved: { glyph: DeviceIcon, label: "On phone" },
  oldTyre: { glyph: TyreIcon, label: "Old tyre" },
  waiting: { glyph: WifiIcon, label: "Needs Wi-Fi" },
  sending: { glyph: CloudUpIcon, label: "Sending" },
  sent: { glyph: CloudCheckIcon, label: "Sent" },
  failed: { glyph: CriticalIcon, label: "Not sent yet" },
};

export function PhotoInput({
  inputRef,
  room,
  onAdd,
}: {
  inputRef?: Ref<HTMLInputElement>;
  room: number;
  onAdd: (file: File) => void;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      capture="environment"
      className="tr-vh"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        if (room > 0 && file !== undefined) onAdd(file);
        e.currentTarget.value = "";
      }}
    />
  );
}

export function PhotoCapture({
  photos,
  onAdd,
  onRemove,
  required,
  reason,
  subject,
  max,
  storageLow,
  onBeforeCameraOpen,
  className,
  ...rest
}: PhotoCaptureProps) {
  const input = useRef<HTMLInputElement>(null);
  const open = () => {
    onBeforeCameraOpen?.();
    input.current?.click();
  };
  const room = max === undefined ? Infinity : Math.max(0, max - photos.length);
  const picker = <PhotoInput inputRef={input} room={room} onAdd={onAdd} />;

  if (storageLow && photos.length === 0) {
    return (
      <div {...rest} className={cx("tr-photos", "tr-photos--ask", className)}>
        <span className="tr-photos__askicon" aria-hidden="true">
          <Icon icon={DeviceIcon} size={22} />
        </span>
        <div>
          <div className="tr-photos__title">Not enough space for photos</div>
          <div className="tr-photos__reason">
            Keep reading. The office will ask for this photo later.
          </div>
        </div>
      </div>
    );
  }

  if (required && photos.length === 0) {
    return (
      <div {...rest} className={cx("tr-photos", "tr-photos--ask", className)}>
        {picker}
        <span className="tr-photos__askicon" aria-hidden="true">
          <Icon icon={CameraIcon} size={22} />
        </span>
        <div>
          <div className="tr-photos__title">Photo needed</div>
          {reason ? <div className="tr-photos__reason">{reason}</div> : null}
        </div>
        <button type="button" className="tr-photos__take" onClick={open}>
          <Icon icon={CameraIcon} size={22} />
          <span>Take photo</span>
        </button>
      </div>
    );
  }

  return (
    <div {...rest} className={cx("tr-photos", className)}>
      {picker}
      <div className="tr-photos__head">
        <span className="tr-photos__title">
          Photos <span className="tr-mono">{photos.length}</span>
        </span>
        <span className="tr-photos__reason" role="status">
          {storageLow ? "Not enough space for photos" : null}
        </span>
        {reason && !storageLow ? <span className="tr-photos__reason">{reason}</span> : null}
      </div>
      <ul className="tr-photos__strip">
        {photos.map((p, i) => {
          const s = PHOTO_STATE[p.state];
          return (
            <li key={p.id} className="tr-photo">
              <img src={p.src} alt={`Photo ${i + 1} of ${subject}`} />
              <span className={cx("tr-photo__state", `tr-photo__state--${p.state}`)}>
                <Icon icon={s.glyph} size={14} />
                {s.label}
              </span>
              {onRemove ? (
                <button
                  type="button"
                  className="tr-photo__remove"
                  aria-label={`Remove photo ${i + 1}`}
                  onClick={() => onRemove(p.id)}
                >
                  <span>
                    <Icon icon={CloseIcon} size={16} />
                  </span>
                </button>
              ) : null}
            </li>
          );
        })}
        {room > 0 && !storageLow ? (
          <li>
            <button type="button" className="tr-photo tr-photo--add" onClick={open}>
              <Icon icon={CameraIcon} size={24} />
              <span>{photos.length > 0 ? "Another" : "Add photo"}</span>
            </button>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
