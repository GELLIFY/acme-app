export function getBaseUrl() {
  if (process.env.NODE_ENV === "test")
    return `http://localhost:${process.env.PORT ?? 3000}`;
  if (typeof window !== "undefined") return window.location.origin;
  return `http://localhost:${process.env.PORT ?? 3000}`;
}
