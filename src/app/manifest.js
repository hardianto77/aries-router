export default function manifest() {
  return {
    name: "Aries Router - AI Infrastructure Management",
    short_name: "Aries Router",
    description: "One endpoint for all your AI providers. Live status, usage portal, and API management.",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0705",
    theme_color: "#0b0705",
    orientation: "portrait-primary",
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
