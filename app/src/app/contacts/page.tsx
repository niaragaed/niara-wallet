// Contacts live inside Pay since W7: /contacts (old links, bookmarks) goes to Pay's contacts section.
import { redirect } from "next/navigation";

export default function Page(): never {
  redirect("/pay?tab=contacts");
}
