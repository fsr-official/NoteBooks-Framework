import "@/app/workspace-styles";
import type { Metadata } from "next";
import { AdminChatModeration } from "@/components/admin-chat-moderation";

export const metadata: Metadata = {
  title: "Chat moderation — NoteBooks",
  robots: { index: false, follow: false },
};

export default function AdminChatModerationPage() {
  return <AdminChatModeration />;
}
