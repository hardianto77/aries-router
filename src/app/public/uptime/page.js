import UptimeView from "../components/UptimeView";

export const metadata = {
  title: "Aries Router - Models Uptime Status",
  description: "Real-time availability and uptime metrics for Aries Router models and combos.",
};

export default function PublicUptimePage() {
  return <UptimeView />;
}
