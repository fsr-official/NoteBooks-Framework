import "@/app/workspace-styles";
import "./chat.css";
import type { Metadata } from "next";
import Link from "next/link";
import { ChatRoomView } from "@/components/chat-room";
import { SiteNavigation } from "@/components/site-navigation";

export const metadata: Metadata = {
  title: "Community chat — NoteBooks",
  description: "Chat with other NoteBooks readers.",
};

export default function ChatPage() {
  return (
    <>
      <SiteNavigation activePage="chat" />
      <main className="chat-page">
        <p className="ai-policy-eyebrow">COMMUNITY</p>
        <h1>Community chat</h1>
        <p className="chat-intro">
          Talk with other readers. Anyone can read; sign in or complete security verification to post.
          Messages are public, show a User Name or Guest, and only the latest 500 are kept.
          See the <Link href="/privacy">Privacy Policy</Link>.
        </p>
        <ChatRoomView room="global" />
      </main>
    </>
  );
}
