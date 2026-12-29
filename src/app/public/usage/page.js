import UsageView from "../components/UsageView";

export const metadata = {
  title: "Aries Router - API Usage Portal",
  description: "Check API key quota, tokens, cost, and request history on Aries Router.",
};

export default function PublicUsagePage() {
  return <UsageView />;
}
