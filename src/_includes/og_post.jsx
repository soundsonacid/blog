// Open Graph card for posts, rendered to PNG at build time by the
// og_images plugin (Satori). Mirrors the static /og.png: warm charcoal,
// acid sine wave, Young Serif wordmark — plus the post title.

const BG = "#14120f";
const INK_BRIGHT = "#f2ead9";
const INK_DIM = "#8d8577";
const ACID = "#d8f34e";
const LINE = "#3a352c";

export default function ({ title }) {
  const text = title ?? "soundsonacid";
  // long titles get a smaller size so they stay on the card
  const fontSize = text.length > 70 ? 44 : text.length > 40 ? 54 : 64;

  return (
    <div
      style={{
        width: "1200px",
        height: "630px",
        display: "flex",
        flexDirection: "column",
        backgroundColor: BG,
        padding: "56px 64px",
      }}
    >
      <svg
        width="1072"
        height="180"
        viewBox="0 0 1072 180"
        style={{ marginTop: "8px" }}
      >
        <line x1="0" y1="90" x2="1072" y2="90" stroke={LINE} strokeWidth="2" />
        <path
          d="M0,90 C67,-13 201,-13 268,90 S 469,193 536,90 S 737,-13 804,90 S 1005,193 1072,90"
          fill="none"
          stroke={ACID}
          strokeWidth="9"
        />
        <circle cx="268" cy="90" r="8" fill={INK_DIM} />
        <circle cx="536" cy="90" r="8" fill={INK_DIM} />
        <circle cx="804" cy="90" r="8" fill={INK_DIM} />
      </svg>

      <div
        style={{
          display: "flex",
          flexGrow: 1,
          alignItems: "flex-end",
          paddingBottom: "48px",
        }}
      >
        <div
          style={{
            fontFamily: "Young Serif",
            fontSize: `${fontSize}px`,
            lineHeight: 1.15,
            letterSpacing: "-0.01em",
            color: INK_BRIGHT,
          }}
        >
          {text}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          <svg width="40" height="30" viewBox="0 0 40 30">
            <path
              d="M4,15 C9,3 15,3 20,15 S 31,27 36,15"
              fill="none"
              stroke={ACID}
              strokeWidth="4"
              strokeLinecap="round"
            />
          </svg>
          <div
            style={{
              fontFamily: "Young Serif",
              fontSize: "32px",
              color: INK_BRIGHT,
              marginLeft: "16px",
            }}
          >
            soundsonacid
          </div>
        </div>
        <div
          style={{
            fontFamily: "JetBrains Mono",
            fontSize: "24px",
            letterSpacing: "0.1em",
            color: INK_DIM,
          }}
        >
          soundsonac.id
        </div>
      </div>
    </div>
  );
}
