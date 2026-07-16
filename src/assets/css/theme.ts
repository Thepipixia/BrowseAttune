export const theme = {
  color: {
    accent: "#2f8cff",
    accentSoft: "#eef6ff",
    text: "#1d1f23",
    secondaryText: "#7c8087",
    mutedText: "#a8abb0",
    surface: "#ffffff",
    subtleSurface: "#f5f5f5",
    border: "#e7e7e5",
    danger: "#d94343",
  },
} as const;

export const themeCssVariables = {
  "--color-accent": theme.color.accent,
  "--color-accent-soft": theme.color.accentSoft,
  "--color-text": theme.color.text,
  "--color-secondary-text": theme.color.secondaryText,
  "--color-muted-text": theme.color.mutedText,
  "--color-surface": theme.color.surface,
  "--color-subtle-surface": theme.color.subtleSurface,
  "--color-border": theme.color.border,
  "--color-danger": theme.color.danger,
} as React.CSSProperties;
