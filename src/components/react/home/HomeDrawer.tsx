import { useEffect, type ReactNode } from "react";

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  icon,
  iconColor = "var(--accent)",
  children,
  width = 520
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon: string;
  iconColor?: string;
  children: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;

    if (open) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 200, display: "flex", justifyContent: "flex-end" }}>
      <div onClick={onClose} style={{ position: "absolute", inset: 0, background: "oklch(0.15 0.01 50 / 0.28)", backdropFilter: "blur(2px)", animation: "fadeIn 0.2s ease" }} />
      <div
        style={{
          position: "relative",
          width,
          maxWidth: "92vw",
          height: "100%",
          background: "var(--bg-card)",
          borderLeft: "1px solid var(--border)",
          display: "flex",
          flexDirection: "column",
          boxShadow: "var(--shadow-lg)",
          animation: "slideInRight 0.28s cubic-bezier(0.22,1,0.36,1)"
        }}
      >
        <div
          style={{
            padding: "20px 24px 18px",
            borderBottom: "1px solid var(--border-light)",
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexShrink: 0
          }}
        >
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              background: `${iconColor}22`,
              color: iconColor,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 16,
              fontWeight: 700
            }}
          >
            {icon}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 600, fontFamily: "DM Serif Display" }}>{title}</div>
            {subtitle && <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 1 }}>{subtitle}</div>}
          </div>
          <button onClick={onClose} style={{ width: 28, height: 28, borderRadius: 7, border: "1px solid var(--border)", background: "transparent", cursor: "pointer", color: "var(--text-muted)", fontSize: 13, transition: "all 0.15s" }}>
            ✕
          </button>
        </div>
        <div
          style={{
            flex: 1,
            overflowY: "scroll",
            scrollbarGutter: "stable",
            padding: "20px 24px 32px"
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
