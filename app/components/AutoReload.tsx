"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { startAutomaticReload } from "../lib/auto-reload";
import { AUTO_RELOAD_EVENT } from "../lib/auto-reload-resume";
import styles from "./AutoReload.module.css";

export function AutoReload() {
  const [seconds, setSeconds] = useState<number | null>(null);
  const controller = useRef<ReturnType<typeof startAutomaticReload> | null>(null);

  useEffect(() => {
    const active = startAutomaticReload({
      onCountdown: setSeconds,
      onReload: () => {
        window.dispatchEvent(new Event(AUTO_RELOAD_EVENT));
        window.location.reload();
      },
    });
    controller.current = active;
    return () => { active.dispose(); controller.current = null; };
  }, []);

  if (seconds === null) return null;
  return <aside className={styles.notice} dir="rtl" aria-label="تحديث تلقائي" data-auto-reload-control="true">
    <span className={styles.icon}><RefreshCw size={20} aria-hidden="true" /></span>
    <div className={styles.copy}><strong role="status">تحديث تلقائي للصفحة<span aria-hidden="true"> خلال {seconds} ثانية</span></strong><small>بيتأجل تلقائيًا لو بدأت تكتب أو تحفظ.</small></div>
    <button type="button" onClick={() => controller.current?.postpone()}>تأجيل 5 دقائق</button>
  </aside>;
}
