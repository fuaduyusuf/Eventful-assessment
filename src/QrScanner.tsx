import { useEffect, useRef, useState } from "react";
import { BrowserQRCodeReader } from "@zxing/browser";
import { ShieldCheck } from "lucide-react";

export default function QrScanner({ onScan }: { onScan: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"starting" | "ready" | "error">("starting");

  useEffect(() => {
    const reader = new BrowserQRCodeReader();
    let active = true;
    let controls: { stop: () => void } | undefined;
    if (!videoRef.current) return;
    void reader.decodeFromVideoDevice(undefined, videoRef.current, (result) => {
      if (result && active) {
        active = false;
        controls?.stop();
        onScan(result.getText());
      }
    }).then((started) => {
      controls = started;
      if (!active) started.stop();
      else setState("ready");
    }).catch(() => {
      if (active) setState("error");
    });
    return () => { active = false; controls?.stop(); };
  }, [onScan]);

  return <div className={`qr-camera ${state === "error" ? "camera-error" : ""}`}>
    <video ref={videoRef} muted playsInline />
    {state === "starting" && <div className="camera-overlay"><span className="camera-spinner" />Starting your camera…</div>}
    {state === "error" && <div className="camera-overlay"><ShieldCheck size={20} /><span>Camera unavailable. Paste a ticket code below.</span></div>}
    {state === "ready" && <div className="camera-frame"><i /><i /><i /><i /></div>}
  </div>;
}
