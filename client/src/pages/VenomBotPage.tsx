import { useState } from "react";
import { Copy, Check, ExternalLink, Bot, Shield, Zap, Sparkles, Terminal, ArrowRight } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

const COMMANDS = [
  { cmd: "/start", desc: "Launch bot and link your FoxyCards account" },
  { cmd: "/balance", desc: "Check current USD balance, VIP rank, and recent top-ups" },
  { cmd: "/drops", desc: "Get real-time notification alerts for newly added CC bins and logs" },
  { cmd: "/check", desc: "Run instant card validity check on purchased orders" },
  { cmd: "/redeem <code>", desc: "Redeem gift or balance codes directly inside Telegram" },
  { cmd: "/support", desc: "Get immediate priority support from on-duty agents" },
];

export default function VenomBotPage() {
  const { toast } = useToast();
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const botUsername = "CardVenomBot";
  const botTelegramUrl = "https://t.me/+vjdwpaHo_oVlMDNh";

  const copyCommand = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedCmd(text);
    toast({ title: "Command copied!", description: text });
    setTimeout(() => setCopiedCmd(null), 2000);
  };

  return (
    <div className="min-h-screen pb-20 pt-6 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl mx-auto space-y-6">
        
        {/* Hero Card */}
        <div className="gui-panel-gold relative overflow-hidden p-6 sm:p-9">
          <div className="relative flex flex-col md:flex-row items-center gap-7 text-center md:text-left">
            {/* Logo Badge */}
            <div className="relative shrink-0">
              <img
                src="/venombot-logo.png"
                alt="VenomBot™ Logo"
                className="relative w-32 h-32 sm:w-40 sm:h-40 rounded-full object-cover border-[4px] border-[#232931] shadow-[0_4px_0_#232931] bg-[#232931]"
              />
              <span className="absolute bottom-1 right-1 flex h-5 w-5 rounded-full border-2 border-[#232931] bg-[#22c55e]" />
            </div>

            {/* Hero Copy */}
            <div className="flex-1 space-y-3">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border-2 border-[#232931] bg-white text-xs font-extrabold text-[#232931] uppercase tracking-wider shadow-[0_2px_0_#232931]">
                <Bot className="h-3.5 w-3.5 text-[#f05d30]" />
                Official Tools · Automation Suite
              </div>

              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#232931] flex items-center justify-center md:justify-start gap-1">
                VenomBot<span className="text-[#f05d30]">™</span>
              </h1>

              <p className="text-sm sm:text-base font-semibold text-[#232931]/80 leading-relaxed max-w-xl">
                The premier automated Telegram companion for FoxyCards. Get instant drop notifications, 
                run rapid card checks, monitor wallet balances, and automate deliveries 24/7 with zero latency.
              </p>

              {/* Action Buttons */}
              <div className="pt-2 flex flex-wrap items-center justify-center md:justify-start gap-3">
                <a
                  href={botTelegramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="gui-btn gui-btn-orange h-11 px-5 text-sm gap-2"
                >
                  <ExternalLink className="h-4 w-4" />
                  Launch VenomBot™
                </a>

                <button
                  onClick={() => copyCommand(`@${botUsername}`)}
                  className="gui-btn gui-btn-blue h-11 px-4 text-xs gap-2"
                >
                  {copiedCmd === `@${botUsername}` ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Copied @{botUsername}
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy @{botUsername}
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Feature Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="gui-panel p-5 space-y-2">
            <div className="gui-badge-coin gui-badge-coin-orange h-11 w-11 mb-3">
              <Zap className="h-5 w-5" />
            </div>
            <h3 className="font-display font-bold text-lg text-[#232931]">Instant Flash Drops</h3>
            <p className="text-xs font-semibold text-[#617389] leading-relaxed">
              Never miss fresh bins or aged accounts. VenomBot™ pings your private chat the instant high-validity stock lands.
            </p>
          </div>

          <div className="gui-panel p-5 space-y-2">
            <div className="gui-badge-coin gui-badge-coin-blue h-11 w-11 mb-3">
              <Shield className="h-5 w-5" />
            </div>
            <h3 className="font-display font-bold text-lg text-[#232931]">Rapid Card Checker</h3>
            <p className="text-xs font-semibold text-[#617389] leading-relaxed">
              Verify purchases seamlessly with our automated gate engine. Instant replacement credits if validity thresholds aren't met.
            </p>
          </div>

          <div className="gui-panel p-5 space-y-2">
            <div className="gui-badge-coin gui-badge-coin-gold h-11 w-11 mb-3">
              <Sparkles className="h-5 w-5" />
            </div>
            <h3 className="font-display font-bold text-lg text-[#232931]">Wallet & Code Redemptions</h3>
            <p className="text-xs font-semibold text-[#617389] leading-relaxed">
              Top up your balance, redeem exclusive promo codes, and check referral earnings directly within Telegram chats.
            </p>
          </div>
        </div>

        {/* Command Reference Section */}
        <div className="gui-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <Terminal className="h-5 w-5 text-[#232931]" />
              <h2 className="font-display text-xl font-bold text-[#232931]">Bot Command Reference</h2>
            </div>
            <span className="text-xs font-bold text-[#232931]/75 font-mono">Click any command to copy</span>
          </div>

          <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {COMMANDS.map((item) => {
              const isCopied = copiedCmd === item.cmd;
              return (
                <button
                  key={item.cmd}
                  onClick={() => copyCommand(item.cmd)}
                  className="gui-panel-cream flex items-center justify-between p-3.5 text-left transition-transform hover:-translate-y-0.5"
                >
                  <div className="space-y-0.5 min-w-0 pr-3">
                    <p className="text-sm font-mono font-extrabold text-[#f05d30]">
                      {item.cmd}
                    </p>
                    <p className="text-xs font-semibold text-[#617389] truncate">
                      {item.desc}
                    </p>
                  </div>
                  <div className="gui-btn gui-btn-yellow shrink-0 h-8 w-8 p-0">
                    {isCopied ? <Check className="h-4 w-4 text-[#15803d]" /> : <Copy className="h-4 w-4" />}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* System Health / Status */}
        <div className="gui-panel p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-3.5 w-3.5 rounded-full border-2 border-[#232931] bg-[#22c55e]" />
            <div>
              <p className="text-xs font-extrabold text-[#232931] uppercase tracking-wider">Bot Network Status</p>
              <p className="text-xs font-semibold text-[#617389]">All clusters operational · Response time &lt; 280ms</p>
            </div>
          </div>
          <a
            href={botTelegramUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="gui-btn gui-btn-blue h-10 px-4 text-xs gap-1.5"
          >
            Open Telegram Session
            <ArrowRight className="h-3.5 w-3.5" />
          </a>
        </div>

      </div>
    </div>
  );
}
