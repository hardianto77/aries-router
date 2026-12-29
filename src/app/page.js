import UptimeView from "./public/components/UptimeView";

export const metadata = {
  title: "Aries Router - Public Status & Uptime",
  description: "Live uptime status for models, combos, and API endpoints powered by Aries Router.",
};

export default function HomePage() {
  return <UptimeView />;
}
