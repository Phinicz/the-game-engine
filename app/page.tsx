import App from "@/components/app";
import { currentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function Page() {
  return <App initialUser={await currentUser()} />;
}
