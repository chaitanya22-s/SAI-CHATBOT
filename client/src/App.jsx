import { useEffect, useRef, useState } from "react";
import { Bot, Plus, Send, Sparkles, UserRound, Menu, X, Trash2, Copy, Check, MessageCircle } from "lucide-react";

const starters = [
  { icon: "✦", title: "Explain a concept", prompt: "Explain a difficult concept in simple terms with an example." },
  { icon: "⌘", title: "Write something", prompt: "Help me write a clear and professional message." },
  { icon: "↗", title: "Plan my next step", prompt: "Help me create a practical step-by-step plan for a goal." },
  { icon: "◎", title: "Build an idea", prompt: "Help me turn an idea into a realistic project." }
];

function App() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(-1);
  const [health, setHealth] = useState({ state: "checking", label: "Connecting…" });
  const endRef = useRef(null);
  const inputRef = useRef(null);
  const abortRef = useRef(null);

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        if (data?.ok && data?.configured) {
          setHealth({ state: "ok", label: "Gemini connected" });
        } else if (data?.ok) {
          setHealth({ state: "warn", label: "API key missing" });
        } else {
          setHealth({ state: "offline", label: "Backend offline" });
        }
      })
      .catch(() => {
        if (active) setHealth({ state: "offline", label: "Backend offline" });
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: loading ? "auto" : "smooth" });
  }, [messages, loading]);

  const newChat = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setMessages([]);
    setInput("");
    setMenuOpen(false);
    inputRef.current?.focus();
  };

  async function sendMessage(text = input) {
    const prompt = text.trim();
    if (!prompt || loading) return;
    const next = [...messages, { role: "user", content: prompt }];
    setMessages(next);
    setInput("");
    setLoading(true);

    const controller = new AbortController();
    abortRef.current = controller;
    let streamed = "";
    let rafId = null;
    let disposed = false;

    const flushAssistant = (content = streamed, error = false) => {
      if (disposed) return;
      setMessages([...next, { role: "assistant", content, error }]);
    };

    const scheduleFlush = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        flushAssistant(streamed, false);
      });
    };

    try {
      const response = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next }),
        signal: controller.signal
      });

      const contentType = response.headers.get("content-type") || "";
      if (!response.ok) {
        const data = contentType.includes("application/json") ? await response.json() : {};
        throw new Error(data.error || `Backend error (HTTP ${response.status}).`);
      }

      if (!contentType.includes("text/event-stream") || !response.body) {
        const data = contentType.includes("application/json") ? await response.json() : {};
        if (!data.answer) throw new Error(data.error || "Unexpected empty response.");
        setMessages([...next, { role: "assistant", content: data.answer }]);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() || "";

        for (const rawEvent of events) {
          const line = rawEvent.split(/\r?\n/).find((l) => l.startsWith("data: "));
          if (!line) continue;
          const payload = JSON.parse(line.slice(6));
          if (payload.error) throw new Error(payload.error);
          if (payload.chunk) {
            streamed += payload.chunk;
            scheduleFlush();
          }
        }
      }

      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (!streamed) {
        throw new Error("No response received. Please try again.");
      }
      flushAssistant(streamed, false);
    } catch (error) {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (error.name === "AbortError") return;
      if (streamed) {
        flushAssistant(`${streamed}\n\n[Interrupted: ${error.message}]`, true);
      } else {
        setMessages([...next, { role: "assistant", content: `I’m sorry — ${error.message}`, error: true }]);
      }
    } finally {
      disposed = true;
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
      inputRef.current?.focus();
    }
  }

  async function copyText(text, index) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(index);
      setTimeout(() => setCopied(-1), 1600);
    } catch {
      setCopied(-1);
    }
  }

  function onSubmit(event) {
    event.preventDefault();
    sendMessage();
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menuOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark"><Sparkles size={19} /></div>
          <div><div className="brand-name">SAI</div><div className="brand-caption">YOUR AI COMPANION</div></div>
          <button className="icon-btn close-menu" onClick={() => setMenuOpen(false)} aria-label="Close menu"><X size={18} /></button>
        </div>
        <button className="new-chat" onClick={newChat}><Plus size={17} /> New conversation</button>
        <div className="side-label">YOUR SPACE</div>
        <div className="side-empty"><MessageCircle size={17} /><span>Your conversations<br />will appear here.</span></div>
        <div className="sidebar-bottom">
          <div className="creator-card">
            <div className="creator-avatar">C</div>
            <div><strong>Creator space</strong><span>Made with intention</span></div>
            <Sparkles size={15} className="creator-spark" />
          </div>
          <div className="sidebar-note">SAI · Thoughtful by design</div>
        </div>
      </aside>

      {menuOpen && <button className="scrim" onClick={() => setMenuOpen(false)} aria-label="Close navigation" />}
      <main className="main-panel">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-btn menu-toggle" onClick={() => setMenuOpen(true)} aria-label="Open menu"><Menu size={19} /></button>
            <span className="mobile-brand">SAI</span>
            <span className="breadcrumb">Personal assistant <span>/</span> <b>New chat</b></span>
          </div>
          <div className={`status ${health.state}`}><span className={`status-dot ${health.state}`} /> {health.label}</div>
        </header>

        <section className={`conversation ${messages.length ? "has-messages" : ""}`}>
          {messages.length === 0 ? (
            <div className="welcome">
              <div className="welcome-orb"><div className="orb-inner"><Sparkles size={29} /></div></div>
              <div className="eyebrow"><span /> A LITTLE CLARITY, A LOT OF POSSIBILITY</div>
              <h1>Good to have you<br /><em>here.</em></h1>
              <p className="welcome-copy">I’m SAI. Bring me a question, a challenge, or a fresh idea.<br className="desktop-break" /> Let’s make something meaningful out of it.</p>
              <div className="suggestion-grid">
                {starters.map((item) => (
                  <button className="suggestion" key={item.title} onClick={() => sendMessage(item.prompt)}>
                    <span className="suggestion-icon">{item.icon}</span>
                    <span><strong>{item.title}</strong><small>{item.prompt}</small></span>
                    <span className="suggestion-arrow">↗</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="message-list">
              {messages.map((message, index) => (
                <article className={`message-row ${message.role}`} key={index}>
                  <div className={`message-avatar ${message.role}`}>
                    {message.role === "user" ? <UserRound size={17} /> : <Sparkles size={17} />}
                  </div>
                  <div className="message-body">
                    <div className="message-author">{message.role === "user" ? "You" : "SAI"}</div>
                    <div className={`message-content ${message.error ? "error-text" : ""}`}>{message.content}</div>
                    {message.role === "assistant" && !message.error && (
                      <button className="copy-btn" onClick={() => copyText(message.content, index)}>
                        {copied === index ? <Check size={13} /> : <Copy size={13} />}
                        {copied === index ? "Copied" : "Copy"}
                      </button>
                    )}
                  </div>
                </article>
              ))}
              {loading && messages[messages.length - 1]?.role !== "assistant" && <article className="message-row assistant"><div className="message-avatar assistant"><Sparkles size={17} /></div><div className="message-body"><div className="message-author">SAI</div><div className="typing"><i /><i /><i /><span>Thinking it through…</span></div></div></article>}
              <div ref={endRef} />
            </div>
          )}
        </section>

        <div className="composer-wrap">
          <form className="composer" onSubmit={onSubmit}>
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
              placeholder="Ask SAI anything…"
              rows={1}
              aria-label="Message SAI"
            />
            <button className="send-btn" type="submit" disabled={!input.trim() || loading} aria-label="Send message"><Send size={17} /></button>
          </form>
          <div className="composer-foot"><span>↵ Enter to send · Shift + Enter for a new line</span><span>SAI can make mistakes. Verify important information.</span></div>
        </div>
        <footer className="page-footer"><span>© 2026 SAI</span><span>BUILT FOR CURIOUS MINDS <b>✦</b></span></footer>
      </main>
    </div>
  );
}

export default App;