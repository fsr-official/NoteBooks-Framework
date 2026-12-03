import "@/app/workspace-styles";
import Link from "next/link";

export default function TermsPage() {
  return (
    <main className="ai-policy-page">
      <Link href="/" className="ai-policy-back">← Back to NoteBooks</Link>
      <p className="ai-policy-eyebrow">NOTEBOOKS</p>
      <h1>Terms of Use</h1>
      <p>These terms apply when you access NoteBooks Framework, its study library, account features, APIs, and community chat. By using the service, you agree to use it responsibly and in accordance with these terms.</p>
      <h2>Acceptable use</h2>
      <p>Do not use the service to break the law, interfere with its operation, bypass access controls or rate limits, abuse other users, or upload or transmit content that you do not have the right to use. Do not attempt to access another person’s account or API keys. We may restrict access when needed to protect the service or its users.</p>
      <h2>Accounts and API keys</h2>
      <p>You are responsible for keeping your sign-in credentials and API keys secure and for activity performed with them. Revoke a key promptly if it may have been exposed. API access is subject to published limits and may be changed or suspended to protect service availability.</p>
      <h2>Content and third-party services</h2>
      <p>Study materials and community messages may include content supplied by users or linked repositories. Their availability and accuracy are not guaranteed. Repository content remains subject to its own license and terms. AI-generated answers may be incomplete or incorrect and should be checked against reliable sources.</p>
      <h2>Availability</h2>
      <p>The service is provided as available. Features may change, be interrupted, or be removed. We do not guarantee uninterrupted access or that content will always remain available.</p>
      <h2>Account controls</h2>
      <p>You can export server-held account data and request account deletion from <Link href="/account/settings">Account settings</Link>. See the <Link href="/privacy">Privacy Policy</Link> for information about data handling and retention.</p>
    </main>
  );
}
