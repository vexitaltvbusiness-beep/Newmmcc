import { useAuth } from "@/hooks/use-auth";
import { useOrders } from "@/hooks/use-orders";
import { useWallet } from "@/hooks/use-wallet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Loader2, Package, Clock, Gift, Mail, Key, User, Calendar, Link2, LogOut, Copy, ExternalLink, Wallet, ArrowUpRight, Settings2, Download } from "lucide-react";
import { useState, useEffect } from "react";
import { Link } from "wouter";
import { cn } from "@/lib/utils";
import { SiBitcoin } from "@/components/BrandIcons";
import { useToast } from "@/hooks/use-toast";
import { CryptoPaymentModal } from "@/components/CryptoPaymentModal";
import { apiFetch, queryClient } from "@/lib/queryClient";
import { useQuery } from "@tanstack/react-query";
import { formatDate, formatDateTime, formatTime } from "@/lib/date-utils";
import { formatOrdersToCsv, triggerCsvDownload } from "@/lib/order-csv";
import { getSafeHref, getSafeTelegramUsername } from "@/lib/safeUrl";

export default function ProfilePage() {
  const { user, isLoading, logout } = useAuth();
  const searchParams = new URLSearchParams(window.location.search);
  const orderId = searchParams.get("order");
  const tabParam = searchParams.get("tab");  
  const { data: orders } = useOrders();
  
  const [selectedOrder, setSelectedOrder] = useState<any>(null);
  const [activeTab, setActiveTab] = useState(() => {
    if (tabParam === "orders") return "orders";
    if (tabParam === "balance") return "balance";
    return "dashboard";
  });

  const { toast } = useToast();

  useEffect(() => {
    if (tabParam === "orders") setActiveTab("orders");
    else if (tabParam === "balance") setActiveTab("balance");
  }, [tabParam]);

  useEffect(() => {
    if (orderId && orders) {
      const order = orders.find((o: any) => o.orderId === orderId || o.id.toString() === orderId);
      if (order) {
        setSelectedOrder(order);
        setActiveTab("orders");
      }
    }
  }, [orderId, orders]);

  if (isLoading || !user) return <div className="flex h-screen items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#ffdc66]" /></div>;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 pb-20 pt-5 sm:px-6 sm:pt-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-extrabold uppercase tracking-widest text-[#ffdc66] drop-shadow-[0_1px_0_#232931]">Account</p>
          <h1 className="gui-canvas-title mt-1 break-words text-[30px] leading-tight [overflow-wrap:anywhere]">
            {activeTab === "dashboard" ? `Welcome back, ${user.username}` : activeTab === "orders" ? "Your orders" : activeTab === "balance" ? "Wallet & payments" : "Account settings"}
          </h1>
          <p className="gui-canvas-subtitle mt-1.5 text-[15px] leading-relaxed">
            {activeTab === "dashboard" ? "Manage your orders, balance, and account details." : activeTab === "orders" ? "Review purchases and access fulfilled order details." : activeTab === "balance" ? "Top up your balance or redeem a gift card." : "Manage your profile, Telegram link, and sign-in details."}
          </p>
        </div>
        <div className="flex w-fit shrink-0 items-center gap-2 rounded-full border-[2.5px] border-[#232931] bg-white px-3.5 py-1.5 text-xs font-extrabold text-[#232931] shadow-[0_2px_0_#232931]">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-[#232931] bg-[#22c55e]" />
          Account active
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid h-auto w-full grid-cols-2 gap-2 rounded-2xl border-[3px] border-[#232931] bg-[#2f3742] p-2 shadow-[0_4px_0_#232931] md:grid-cols-4">
          <TabsTrigger value="dashboard" className="gui-btn h-11 gap-2 rounded-xl text-sm font-extrabold bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] text-[#232931] data-[state=active]:from-[#ff7e52] data-[state=active]:to-[#f05d30] data-[state=active]:text-white">
            <User className="h-4 w-4" /> Overview
          </TabsTrigger>
          <TabsTrigger value="orders" className="gui-btn h-11 gap-2 rounded-xl text-sm font-extrabold bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] text-[#232931] data-[state=active]:from-[#ff7e52] data-[state=active]:to-[#f05d30] data-[state=active]:text-white">
            <Package className="h-4 w-4" /> Orders
          </TabsTrigger>
          <TabsTrigger value="balance" className="gui-btn h-11 gap-2 rounded-xl text-sm font-extrabold bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] text-[#232931] data-[state=active]:from-[#ff7e52] data-[state=active]:to-[#f05d30] data-[state=active]:text-white">
            <Wallet className="h-4 w-4" /> Balance
          </TabsTrigger>
          <TabsTrigger value="settings" className="gui-btn h-11 gap-2 rounded-xl text-sm font-extrabold bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] text-[#232931] data-[state=active]:from-[#ff7e52] data-[state=active]:to-[#f05d30] data-[state=active]:text-white">
            <Settings2 className="h-4 w-4" /> Settings
          </TabsTrigger>
        </TabsList>

        <TabsContent value="dashboard" className="pt-5 sm:pt-6">
          <DashboardTab
            user={user}
            logout={logout}
            orderCount={orders?.length || 0}
            openOrders={() => setActiveTab("orders")}
            openBalance={() => setActiveTab("balance")}
            openSettings={() => setActiveTab("settings")}
          />
        </TabsContent>

        <TabsContent value="orders" className="pt-5 sm:pt-6">
          <OrdersTab />
        </TabsContent>

        <TabsContent value="balance" className="pt-5 sm:pt-6">
          <BalanceTab user={user} />
        </TabsContent>

        <TabsContent value="settings" className="pt-5 sm:pt-6">
          <SettingsTab user={user} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function DashboardTab({
  user,
  logout,
  orderCount,
  openOrders,
  openBalance,
  openSettings,
}: {
  user: any;
  logout: () => void;
  orderCount: number;
  openOrders: () => void;
  openBalance: () => void;
  openSettings: () => void;
}) {
  return (
    <div className="space-y-5">
      <div className="grid gap-4 lg:grid-cols-[1.15fr_0.85fr]">
        <Card className="gui-panel-gold relative overflow-hidden">
          <CardContent className="relative space-y-6 p-5 sm:p-7">
            <div className="flex items-center gap-2 text-sm font-extrabold text-[#232931]">
              <span className="gui-badge-coin gui-badge-coin-blue h-8 w-8">
                <Wallet className="h-4 w-4" />
              </span>
              Available balance
            </div>
            <div>
              <p className="font-display text-4xl font-bold tracking-tight text-[#232931] sm:text-5xl">${((user.balance || 0) / 100).toFixed(2)}</p>
              <p className="mt-2 text-sm font-bold text-[#232931]/75">Ready to use on your next order</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t-2 border-dashed border-[#232931]/30 pt-4">
              <span className="text-xs font-extrabold uppercase tracking-wide text-[#232931]/75">Current account balance</span>
              <button onClick={openBalance} className="gui-btn gui-btn-orange h-10 px-4 text-sm gap-2">
                <ArrowUpRight className="h-4 w-4" /> Manage balance
              </button>
            </div>
          </CardContent>
        </Card>

        <Card className="gui-panel overflow-hidden">
          <CardHeader className="flex flex-row items-start justify-between space-y-0 border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] pb-4">
            <div>
              <CardTitle className="font-display text-lg text-[#232931]">Account details</CardTitle>
              <CardDescription className="mt-0.5 text-xs font-bold text-[#232931]/75">Your profile information</CardDescription>
            </div>
            <button aria-label="Account settings" onClick={openSettings} className="gui-circle-btn gui-btn-blue h-9 w-9">
              <Settings2 className="h-4 w-4" />
            </button>
          </CardHeader>
          <CardContent className="grid gap-x-5 p-5 sm:grid-cols-2">
            {[
              { label: "Username", value: user.username || "—", icon: User },
              { label: "Email", value: user.email || "Not added", icon: Mail },
              { label: "Telegram", value: user.telegramUsername || "Not linked", icon: Link2 },
              { label: "Member since", value: formatDate(user.createdAt), icon: Calendar },
            ].map(({ label, value, icon: Icon }) => (
              <div key={label} className="flex min-w-0 items-center gap-3 border-t-2 border-dashed border-[#cbd5e1] py-3 first:border-t-0 sm:[&:nth-child(2)]:border-t-0">
                <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border-2 border-[#232931] bg-[#ffdc66] text-[#232931] shadow-[0_2px_0_#232931]"><Icon className="h-4 w-4" /></div>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold uppercase text-[#617389]">{label}</p>
                  <p className="truncate text-sm font-extrabold text-[#232931]">{value}</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <button onClick={openOrders} className="gui-panel group flex items-center justify-between p-5 text-left transition-transform hover:-translate-y-0.5">
          <span className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-full border-[2.5px] border-[#232931] bg-[#2ca6ea] text-white shadow-[0_2px_0_#232931]"><Package className="h-5 w-5" /></span>
            <span><span className="block text-sm font-extrabold text-[#232931]">Order history</span><span className="mt-0.5 block text-xs font-semibold text-[#617389]">{orderCount} {orderCount === 1 ? "order" : "orders"} on your account</span></span>
          </span>
          <ArrowUpRight className="h-5 w-5 text-[#f05d30]" />
        </button>
        <button onClick={openSettings} className="gui-panel group flex items-center justify-between p-5 text-left transition-transform hover:-translate-y-0.5">
          <span className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-full border-[2.5px] border-[#232931] bg-[#ffdc66] text-[#232931] shadow-[0_2px_0_#232931]"><Settings2 className="h-5 w-5" /></span>
            <span><span className="block text-sm font-extrabold text-[#232931]">Security & preferences</span><span className="mt-0.5 block text-xs font-semibold text-[#617389]">Update your email, password, or Telegram link</span></span>
          </span>
          <ArrowUpRight className="h-5 w-5 text-[#f05d30]" />
        </button>
      </div>

      <div className="flex justify-end">
        <button onClick={logout} className="gui-btn gui-btn-orange h-10 px-5 text-sm gap-2" data-testid="button-logout">
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      </div>
    </div>
  );
}

function TelegramLinkSettings() {
  const [dailyRewardCode, setDailyRewardCode] = useState("");
  const [dailyRewardCodeLoading, setDailyRewardCodeLoading] = useState(false);
  const { toast } = useToast();

  const { data: tgConfig } = useQuery<{
    brandName: string;
    botUsername: string;
    requiredChannelTitle: string;
    requiredChannelUrl: string;
    requireNameKeyword: boolean;
    requiredNameKeyword: string;
    dailyRewardCents: number;
    dailyReferralStartBonusCents: number;
  }>({
    queryKey: ["/api/telegram/config"],
  });

  const brandName = tgConfig?.brandName || "FoxyCards";
  const botUsername = (tgConfig?.botUsername || "OmniMarketCCBot").replace(/^@+/, "");
  const channelTitle = tgConfig?.requiredChannelTitle || `${brandName} rewards channel`;
  const channelUrl = tgConfig?.requiredChannelUrl || "https://t.me/+vjdwpaHo_oVlMDNh";
  const requiredKeyword = tgConfig?.requiredNameKeyword || "FoxyCards";
  const requireNameKeyword = tgConfig?.requireNameKeyword ?? true;
  const referralDollars = ((tgConfig?.dailyReferralStartBonusCents ?? 100) / 100).toFixed(2);
  const dailyDollars = ((tgConfig?.dailyRewardCents ?? 100) / 100).toFixed(2);

  const createDailyRewardCode = async () => {
    setDailyRewardCodeLoading(true);
    try {
      const response = await apiFetch("/api/telegram/daily-rewards/link-code", {
        method: "POST",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Could not create a link code");
      setDailyRewardCode(data.code);
      toast({ title: "One-time code created", description: `Send /link followed by this code to @${botUsername}.` });
    } catch (error: any) {
      toast({ title: "Could not create code", description: error.message, variant: "destructive" });
    } finally {
      setDailyRewardCodeLoading(false);
    }
  };

  const copyLinkCommand = async () => {
    try {
      await navigator.clipboard.writeText(`/link ${dailyRewardCode}`);
      toast({ title: "Telegram command copied", description: `Paste it into your private chat with @${botUsername}.` });
    } catch {
      toast({ title: "Could not copy command", description: "Select the code and copy it manually.", variant: "destructive" });
    }
  };

  return (
    <div className="w-full max-w-3xl space-y-4 sm:space-y-5">
      <Card className="gui-panel overflow-hidden">
        <CardHeader className="border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b]">
          <CardTitle className="flex items-center gap-2 font-display text-[#232931]">
            <Link2 className="h-5 w-5 text-[#232931]" />
            Link Telegram Account
          </CardTitle>
          <CardDescription className="text-xs font-bold text-[#232931]/75">
            Connect your Telegram account to claim drops and receive ${dailyDollars}/day eligible rewards.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5 p-4 sm:p-6">
          {(() => {
            const safeChannelUrl = getSafeHref(channelUrl, { allowRelative: false, allowTelegramScheme: true });
            const safeBotUsername = getSafeTelegramUsername(botUsername);
            return (
              <>
                <ol className="list-inside list-decimal space-y-2 text-sm font-semibold text-[#4b5563]">
                  <li>
                    In Telegram, join{" "}
                    {safeChannelUrl ? (
                      <a
                        href={safeChannelUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-extrabold text-[#2e8ae6] underline underline-offset-2"
                      >
                        {channelTitle}
                      </a>
                    ) : (
                      <span className="font-extrabold text-[#232931]">{channelTitle}</span>
                    )}
                    .
                  </li>
                  {requireNameKeyword && (
                    <li>
                      Put <span className="font-extrabold text-[#232931]">{requiredKeyword}</span> in your Telegram first or last name.
                    </li>
                  )}
                  <li>
                    Generate a code below, then open <span className="font-bold text-[#232931]">@{safeBotUsername || botUsername}</span> in a private chat and send{" "}
                    <span className="font-mono font-bold text-[#232931]">/link CODE</span>.
                  </li>
                </ol>
                <p className="text-sm font-semibold text-[#617389]">
                  Link here to receive your ${referralDollars} referral bonuses in your {brandName} balance. You can share your referral link before linking.
                </p>
                <div className="flex flex-wrap gap-3">
                  <button onClick={createDailyRewardCode} disabled={dailyRewardCodeLoading} className="gui-btn gui-btn-blue h-11 w-full px-5 text-sm sm:w-auto gap-2">
                    {dailyRewardCodeLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                    {dailyRewardCodeLoading ? "Creating code..." : "Generate Telegram link code"}
                  </button>
                  {safeChannelUrl && (
                    <a
                      href={safeChannelUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="gui-btn gui-btn-yellow h-11 w-full px-5 text-sm sm:w-auto gap-2"
                    >
                      <ExternalLink className="h-4 w-4" />
                      Join Drops Channel
                    </a>
                  )}
                </div>
                {dailyRewardCode && (
                  <div className="gui-alert gui-alert-info p-4 sm:p-5">
                    <p className="text-xs font-extrabold uppercase tracking-wider">Your one-time code</p>
                    <p className="mt-2 break-all font-mono text-2xl font-black tracking-[0.12em] text-[#232931] sm:text-3xl sm:tracking-[0.2em]">{dailyRewardCode}</p>
                    <p className="mt-2 text-sm font-semibold">Open @{safeBotUsername || botUsername} below within 15 minutes. Your one-time code will be sent securely to finish linking.</p>
                    <div className="mt-4 flex flex-wrap gap-3">
                      {safeBotUsername && (
                        <a
                          href={`https://t.me/${encodeURIComponent(safeBotUsername)}?start=link_${encodeURIComponent(dailyRewardCode)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="gui-btn gui-btn-orange h-10 px-4 text-sm gap-2"
                        >
                          <ExternalLink className="h-4 w-4" />
                          Open @{safeBotUsername}
                        </a>
                      )}
                      <button className="gui-btn gui-btn-yellow h-10 px-4 text-sm gap-2" onClick={copyLinkCommand}>
                        <Copy className="h-4 w-4" />
                        Copy /link command instead
                      </button>
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </CardContent>
      </Card>
      <p className="text-sm font-bold text-white/85 drop-shadow-[0_1px_0_#232931]">
        Already linked? You don’t need to generate another code. Daily rewards are sent automatically when your account meets the eligibility requirements.
      </p>
    </div>
  );
}

function SettingsTab({ user }: { user: any }) {
  const { logout } = useAuth();
  const [newTelegram, setNewTelegram] = useState(user.telegramUsername || "");
  const [newEmail, setNewEmail] = useState(user.email || "");
  const [confirmEmail, setConfirmEmail] = useState("");
  const [emailPassword, setEmailPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const { toast } = useToast();

  const handleUpdateTelegram = async () => {
    try {
      const res = await apiFetch("/api/user/telegram", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ telegramUsername: newTelegram }),
      });
      if (!res.ok) throw new Error("Failed to update");
      toast({ title: "Telegram Updated" });
    } catch {
      toast({ title: "Error", description: "Failed to update telegram", variant: "destructive" });
    }
  };

  const handleUpdateEmail = async () => {
    if (!newEmail.trim()) return toast({ title: "Error", description: "Email is required", variant: "destructive" });
    if (newEmail !== confirmEmail) return toast({ title: "Error", description: "Emails do not match", variant: "destructive" });
    if (!emailPassword) return toast({ title: "Error", description: "Current password is required to change email", variant: "destructive" });
    try {
      const res = await apiFetch("/api/user/email", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: newEmail, currentPassword: emailPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed");
      setEmailPassword("");
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });
      toast({ title: "Email Updated" });
    } catch (e: any) {
      toast({ title: "Error", description: e.message || "Failed to update email", variant: "destructive" });
    }
  };

  const handleUpdatePassword = async () => {
    if (newPassword !== confirmPassword) {
      toast({ title: "Error", description: "Passwords do not match", variant: "destructive" });
      return;
    }
    try {
      const res = await apiFetch("/api/user/password", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed");
      toast({ title: "Password Updated" });
      setCurrentPassword(""); setNewPassword(""); setConfirmPassword("");
    } catch (e: any) {
      toast({ title: "Error", description: e.message || "Failed to update password", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6">
      <TelegramLinkSettings />

      <Card className="gui-panel">
        <CardContent className="p-6 space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
            <Key className="h-4 w-4 text-[#f05d30]" />
            <span className="text-[#617389]">ID:</span>
            <span className="break-all font-mono text-xs font-bold text-[#232931]">{user.id}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
            <User className="h-4 w-4 text-[#2ca6ea]" />
            <span className="text-[#617389]">Username:</span>
            <span className="font-extrabold text-[#232931]">{user.username}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
            <Mail className="h-4 w-4 text-[#f7be2b]" />
            <span className="text-[#617389]">Email:</span>
            <span className="font-bold text-[#232931]">{user.email || user.username}</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
            <Link2 className="h-4 w-4 text-[#617389]" />
            <span className="text-[#617389]">Referer:</span>
            <span className="font-bold text-[#232931]">N/A</span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
            <Calendar className="h-4 w-4 text-[#2ca6ea]" />
            <span className="text-[#617389]">Joined:</span>
            <span className="font-bold text-[#232931]">{formatDate(user.createdAt)} {formatTime(user.createdAt)}</span>
          </div>
          
          <div className="flex items-center gap-3 pt-4">
            <button className="gui-btn gui-btn-orange h-10 w-full px-5 text-sm sm:w-auto gap-2" onClick={() => logout()} data-testid="button-logout">
              <LogOut className="h-4 w-4" /> Logout
            </button>
          </div>
        </CardContent>
      </Card>

      <Card className="gui-panel overflow-hidden">
        <CardHeader className="border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b]">
          <CardTitle className="font-display text-lg text-[#232931]">Change Email</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 p-5 sm:p-6">
          <div>
            <label className="text-xs font-extrabold uppercase tracking-wide text-[#232931] mb-1.5 block">New Email</label>
            <Input 
              className="gui-input h-11"
              placeholder="name@example.com" 
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              data-testid="input-new-email"
            />
          </div>
          <div>
            <label className="text-xs font-extrabold uppercase tracking-wide text-[#232931] mb-1.5 block">Confirm Email</label>
            <Input 
              className="gui-input h-11"
              placeholder="name@example.com" 
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
              data-testid="input-confirm-email"
            />
          </div>
          <div>
            <label className="text-xs font-extrabold uppercase tracking-wide text-[#232931] mb-1.5 block">Current Password</label>
            <Input
              className="gui-input h-11"
              type="password"
              placeholder="Current password"
              value={emailPassword}
              onChange={(e) => setEmailPassword(e.target.value)}
              data-testid="input-email-current-password"
            />
          </div>
          <button className="gui-btn gui-btn-blue h-10 w-full px-5 text-sm sm:w-auto gap-2" onClick={handleUpdateEmail} data-testid="button-update-email">
            <Mail className="h-4 w-4" /> Update Email
          </button>
        </CardContent>
      </Card>

      <Card className="gui-panel overflow-hidden">
        <CardHeader className="border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b]">
          <CardTitle className="font-display text-lg text-[#232931]">Change Password</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 p-5 sm:p-6">
          <div>
            <label className="text-xs font-extrabold uppercase tracking-wide text-[#232931] mb-1.5 block">Current Password</label>
            <Input 
              className="gui-input h-11"
              type="password"
              placeholder="Current password" 
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              data-testid="input-current-password"
            />
          </div>
          <div>
            <label className="text-xs font-extrabold uppercase tracking-wide text-[#232931] mb-1.5 block">New Password</label>
            <Input 
              className="gui-input h-11"
              type="password"
              placeholder="********" 
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              data-testid="input-new-password"
            />
          </div>
          <div>
            <label className="text-xs font-extrabold uppercase tracking-wide text-[#232931] mb-1.5 block">Confirm Password</label>
            <Input 
              className="gui-input h-11"
              type="password"
              placeholder="********" 
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              data-testid="input-confirm-password"
            />
          </div>
          <button className="gui-btn gui-btn-orange h-10 w-full px-5 text-sm sm:w-auto gap-2" onClick={handleUpdatePassword} data-testid="button-update-password">
            <Key className="h-4 w-4" /> Update Password
          </button>
        </CardContent>
      </Card>
    </div>
  );
}

function OrdersTab() {
  const { data: orders, isLoading, refetch } = useOrders();
  const [selectedOrder, setSelectedOrder] = useState<any>(null);
  const { toast } = useToast();

  const handleDownloadCsv = () => {
    if (!orders || orders.length === 0) return;
    const csvContent = formatOrdersToCsv(orders);
    triggerCsvDownload(csvContent);
    toast({
      title: "CSV downloaded",
      description: `Exported ${orders.length} ${orders.length === 1 ? "order" : "orders"} to CSV.`,
    });
  };
  
  if (isLoading) return <div className="flex justify-center py-20"><Loader2 className="animate-spin text-[#ffdc66]" /></div>;
  
  return (
    <div className="space-y-4">
      {!orders || orders.length === 0 ? (
        <div className="gui-panel text-center py-16 px-4">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full border-[3px] border-[#232931] bg-[#ffdc66] shadow-[0_3px_0_#232931]">
            <Package className="h-8 w-8 text-[#232931]" />
          </div>
          <h3 className="font-display text-xl font-bold mb-2 text-[#232931]">No orders found</h3>
          <Link href="/">
            <button className="gui-btn gui-btn-orange h-10 px-5 text-sm">Browse Marketplace</button>
          </Link>
        </div>
      ) : (
        <Card className="gui-panel overflow-hidden">
          <CardContent className="p-0">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-4 py-3">
              <span className="gui-counter-blue">{orders.length} {orders.length === 1 ? "order" : "orders"}</span>
              <div className="flex items-center gap-2">
                <button className="gui-download-btn h-9 pr-3 text-xs" onClick={handleDownloadCsv} data-testid="button-download-orders-csv">
                  <span className="gui-download-btn-icon h-7 w-7"><Download className="h-3.5 w-3.5" /></span>
                  Download CSV
                </button>
                <button className="gui-btn gui-btn-blue h-9 px-3 text-xs gap-1.5" onClick={() => refetch()} data-testid="button-refresh-orders-mobile">
                  <Clock className="h-3.5 w-3.5" /> Refresh
                </button>
              </div>
            </div>
            <div className="space-y-3 p-3 lg:hidden">
              {orders.map((order, index) => {
                const productItems = order.items.filter((i: any) => i.itemType !== "card");
                const cardItems = order.items.filter((i: any) => i.itemType === "card");
                const titleParts: string[] = [];
                if (productItems.length > 0) titleParts.push(productItems.map((i: any) => i.variant?.name || "Product").join(", "));
                if (cardItems.length > 0) titleParts.push(`${cardItems.length} Card${cardItems.length > 1 ? "s" : ""}`);
                const hasCards = cardItems.length > 0;
                const hasProducts = productItems.length > 0;
                const typeLabel = hasCards && hasProducts ? "Mixed" : hasCards ? "Cards" : "Order";
                const status = order.status as string;
                const statusColor =
                  status === "fulfilled" || status === "paid" || status === "delivering" || status === "replaced"
                    ? "text-[#15803d]"
                    : status === "refunded"
                      ? "text-[#b45309]"
                      : status === "unpaid" || status === "waiting_payment"
                        ? "text-[#b91c1c]"
                        : "text-[#0369a1]";
                const statusLabel =
                  status === "fulfilled" || status === "delivering" ? "Fulfilled"
                    : status === "paid" ? "Paid"
                      : status === "replaced" ? "Replaced"
                        : status === "refunded" ? "Refunded"
                          : status === "pending" ? "Pending"
                            : status === "unpaid" || status === "waiting_payment" ? "Unpaid"
                              : status;

                return (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => setSelectedOrder(order)}
                    aria-label={`View order ${index + 1}: ${titleParts.join(" + ")}`}
                    className="gui-panel-cream w-full p-4 text-left transition-transform hover:-translate-y-0.5"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Badge variant="outline" className={cn("mb-2 border-2 border-[#232931] font-bold", hasCards && !hasProducts ? "bg-[#fef3c7] text-[#b45309]" : hasCards && hasProducts ? "bg-[#ede9fe] text-[#6d28d9]" : "bg-[#e0f2fe] text-[#0369a1]")}>
                          {typeLabel}
                        </Badge>
                        <p className="break-words text-sm font-extrabold leading-5 text-[#232931]">{titleParts.join(" + ")}</p>
                        <p className="mt-1 text-xs font-semibold text-[#617389]">Order {index + 1} · {formatDate(order.createdAt)}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-sm font-black text-[#f05d30]">${(order.total / 100).toFixed(2)}</p>
                        <p className={cn("mt-2 text-xs font-extrabold", statusColor)}>{statusLabel}</p>
                      </div>
                    </div>
                    <p className="mt-3 border-t-2 border-dashed border-[#cbd5e1] pt-3 text-xs font-extrabold text-[#2ca6ea]">View order details <span aria-hidden="true">→</span></p>
                  </button>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-sm">
                <thead className="border-b-2 border-[#232931] bg-[#f8fafc] text-xs font-extrabold uppercase tracking-wide text-[#232931]">
                  <tr>
                    <th className="text-left p-4">#</th>
                    <th className="text-left p-4">Type</th>
                    <th className="text-left p-4">Title</th>
                    <th className="text-left p-4">Total</th>
                    <th className="text-left p-4">Status</th>
                    <th className="text-right p-4">
                      <button className="gui-circle-btn gui-btn-blue h-8 w-8 ml-auto" onClick={() => refetch()} data-testid="button-refresh-orders" aria-label="Refresh orders">
                        <Clock className="h-3.5 w-3.5" />
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order, index) => {
                    const productItems = order.items.filter((i: any) => i.itemType !== 'card');
                    const cardItems = order.items.filter((i: any) => i.itemType === 'card');
                    const titleParts: string[] = [];
                    if (productItems.length > 0) titleParts.push(productItems.map((i: any) => i.variant?.name || 'Product').join(', '));
                    if (cardItems.length > 0) titleParts.push(`${cardItems.length} Card${cardItems.length > 1 ? 's' : ''}`);
                    const hasCards = cardItems.length > 0;
                    const hasProducts = productItems.length > 0;
                    const typeLabel = hasCards && hasProducts ? 'Mixed' : hasCards ? 'Cards' : 'Order';

                    return (
                    <tr key={order.id} className="border-b-2 border-dashed border-[#cbd5e1] last:border-0 cursor-pointer hover:bg-[#fff8d6] transition-colors" onClick={() => setSelectedOrder(order)}>
                      <td className="p-4 font-bold text-[#232931]">{index + 1}</td>
                      <td className="p-4">
                        <Badge variant="outline" className={cn("border-2 border-[#232931] font-bold", hasCards && !hasProducts ? 'bg-[#fef3c7] text-[#b45309]' : hasCards && hasProducts ? 'bg-[#ede9fe] text-[#6d28d9]' : 'bg-[#e0f2fe] text-[#0369a1]')}>
                          {typeLabel}
                        </Badge>
                      </td>
                      <td className="p-4 font-bold text-[#232931] truncate max-w-[200px]">
                        {titleParts.join(' + ')}
                      </td>
                      <td className="p-4 font-black text-[#f05d30]">${(order.total / 100).toFixed(2)}</td>
                      <td className="p-4">
                        <span className={`flex items-center gap-2 font-bold ${
                          (order.status as string) === 'fulfilled' || (order.status as string) === 'paid' || (order.status as string) === 'delivering' || (order.status as string) === 'replaced' ? 'text-[#15803d]'
                          : (order.status as string) === 'unpaid' || (order.status as string) === 'waiting_payment' ? 'text-[#b91c1c]'
                          : (order.status as string) === 'refunded' ? 'text-[#b45309]'
                          : 'text-[#0369a1]'
                        }`}>
                          <span className={`w-2.5 h-2.5 rounded-full border border-[#232931] ${
                            (order.status as string) === 'fulfilled' || (order.status as string) === 'paid' || (order.status as string) === 'delivering' || (order.status as string) === 'replaced' ? 'bg-[#22c55e]'
                            : (order.status as string) === 'unpaid' || (order.status as string) === 'waiting_payment' ? 'bg-[#ef4444]'
                            : (order.status as string) === 'refunded' ? 'bg-[#f59e0b]'
                            : 'bg-[#2ca6ea]'
                          }`} />
                          {(order.status as string) === 'fulfilled' || (order.status as string) === 'delivering' ? 'Fulfilled' : (order.status as string) === 'paid' ? 'Paid' : (order.status as string) === 'replaced' ? 'Replaced' : (order.status as string) === 'refunded' ? 'Refunded' : (order.status as string) === 'pending' ? 'Pending' : (order.status as string) === 'unpaid' || (order.status as string) === 'waiting_payment' ? 'Unpaid' : order.status}
                          <br />
                          <span className="text-xs font-semibold text-[#617389]">on {formatDate(order.createdAt)}</span>
                        </span>
                      </td>
                      <td className="p-4 text-right">
                        <button className="gui-circle-btn gui-btn-yellow h-8 w-8 ml-auto" data-testid={`button-view-order-${order.id}`} aria-label="View order">
                          <Package className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-center gap-2 p-4 border-t-[3px] border-[#232931] bg-[#f8fafc] font-bold text-[#232931]">
              <span className="text-[#617389]">«</span>
              <span className="text-sm">1 of 1</span>
              <span className="text-[#617389]">»</span>
            </div>
          </CardContent>
        </Card>
      )}

      {selectedOrder && (
        <OrderDetailsSheet 
          order={selectedOrder} 
          open={!!selectedOrder} 
          onOpenChange={(open) => !open && setSelectedOrder(null)} 
        />
      )}
    </div>
  );
}

function OrderDetailsSheet({ order, open, onOpenChange }: { order: any; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [activeTab, setActiveTab] = useState("info");
  const [viewingStockIdx, setViewingStockIdx] = useState<number | null>(null);
  const { toast } = useToast();

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast({ title: "Copied!" });
  };

  const viewingItem = viewingStockIdx !== null ? order.items?.[viewingStockIdx] : null;

  if (viewingItem) {
    const content = viewingItem.itemType === 'card' && viewingItem.card
      ? `${viewingItem.card.cardNumber} | ${viewingItem.card.expiry} | ${viewingItem.card.cvv}`
      : viewingItem.stockItem?.content || '';

    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="w-full sm:max-w-md bg-[#77889e] border-l-[3px] border-[#232931] text-[#232931] p-0">
          <div className="flex h-full flex-col space-y-5 p-4 sm:p-6">
            <h2 className="font-display text-xl font-bold text-white drop-shadow-[0_2px_0_#232931]">Order info</h2>

            <div className="flex-1 flex flex-col gap-4">
              <div
                className="gui-panel p-4 text-sm font-mono font-bold text-[#232931] break-all cursor-pointer min-h-[120px] space-y-3"
                onClick={() => copyToClipboard(content)}
                data-testid="stock-content-box"
              >
                {content.split(/\n\n+/).filter(Boolean).map((chunk: string, ci: number, arr: string[]) => (
                  <div key={ci}>
                    <span className="whitespace-pre-wrap">{chunk.trim()}</span>
                    {ci < arr.length - 1 && <div className="mt-3 border-t-2 border-dashed border-[#cbd5e1]" />}
                  </div>
                ))}
              </div>
              <button
                className="gui-btn gui-btn-orange w-full text-sm h-11"
                onClick={() => setViewingStockIdx(null)}
                data-testid="button-stock-back"
              >
                Back
              </button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md bg-[#77889e] border-l-[3px] border-[#232931] text-[#232931] p-0">
        <div className="flex h-full flex-col space-y-5 p-4 sm:p-6">
          <h2 className="font-display text-xl font-bold text-white drop-shadow-[0_2px_0_#232931]">Order info</h2>

          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full flex-1">
            <TabsList className="grid w-full grid-cols-2 gap-2 rounded-xl border-[2.5px] border-[#232931] bg-[#2f3742] p-1.5 h-auto">
              <TabsTrigger 
                value="info" 
                className="gui-btn h-9 rounded-lg text-xs font-extrabold uppercase tracking-wider bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] text-[#232931] data-[state=active]:from-[#ff7e52] data-[state=active]:to-[#f05d30] data-[state=active]:text-white"
              >
                Info
              </TabsTrigger>
              <TabsTrigger 
                value="products" 
                className="gui-btn h-9 rounded-lg text-xs font-extrabold uppercase tracking-wider bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] text-[#232931] data-[state=active]:from-[#ff7e52] data-[state=active]:to-[#f05d30] data-[state=active]:text-white"
              >
                Products
              </TabsTrigger>
            </TabsList>

            <TabsContent value="info" className="pt-4">
              <div className="gui-panel p-4 space-y-3">
                <div className="space-y-0.5">
                  <p className="text-[10px] font-extrabold text-[#617389] uppercase">ID</p>
                  <p className="text-xs font-mono font-bold text-[#232931] break-all">{order.orderId}</p>
                </div>
                <div className="space-y-0.5 border-t-2 border-dashed border-[#cbd5e1] pt-2.5">
                  <p className="text-[10px] font-extrabold text-[#617389] uppercase">Creation date</p>
                  <p className="text-xs font-bold text-[#232931]">{formatDateTime(order.createdAt)}</p>
                </div>
                <div className="space-y-0.5 border-t-2 border-dashed border-[#cbd5e1] pt-2.5">
                  <p className="text-[10px] font-extrabold text-[#617389] uppercase">Reason</p>
                  <p className="text-xs font-bold text-[#232931]">cart</p>
                </div>
                <div className="space-y-0.5 border-t-2 border-dashed border-[#cbd5e1] pt-2.5">
                  <p className="text-[10px] font-extrabold text-[#617389] uppercase">Expected amount</p>
                  <p className="text-xs font-extrabold text-[#232931]">${(order.total / 100).toFixed(2)}</p>
                </div>
                <div className="space-y-0.5 border-t-2 border-dashed border-[#cbd5e1] pt-2.5">
                  <p className="text-[10px] font-extrabold text-[#617389] uppercase">Paid amount</p>
                  <p className="text-xs font-extrabold text-[#f05d30]">${(order.total / 100).toFixed(2)}</p>
                </div>
                <div className="space-y-0.5 border-t-2 border-dashed border-[#cbd5e1] pt-2.5">
                  <p className="text-[10px] font-extrabold text-[#617389] uppercase">Status</p>
                  <p className={`text-xs font-extrabold ${
                    order.status === 'fulfilled' || order.status === 'paid' || order.status === 'delivering' || order.status === 'replaced' ? 'text-[#15803d]'
                    : order.status === 'unpaid' || order.status === 'waiting_payment' ? 'text-[#b91c1c]'
                    : order.status === 'refunded' ? 'text-[#b45309]'
                    : 'text-[#0369a1]'
                  }`}>
                    {order.status === 'fulfilled' || order.status === 'delivering' ? 'Fulfilled' : order.status === 'paid' ? 'Paid' : order.status === 'replaced' ? 'Replaced' : order.status === 'refunded' ? 'Refunded' : order.status === 'pending' ? 'Pending' : order.status === 'unpaid' || order.status === 'waiting_payment' ? 'Unpaid' : order.status}
                  </p>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="products" className="pt-4 space-y-3 overflow-y-auto max-h-[60vh]">
              {order.items?.map((item: any, idx: number) => (
                <div key={idx} className="gui-panel p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className={item.itemType === 'card' ? 'border-2 border-[#232931] bg-[#fef3c7] text-[#b45309] text-[10px] font-bold' : 'border-2 border-[#232931] bg-[#e0f2fe] text-[#0369a1] text-[10px] font-bold'}>
                      {item.itemType === 'card' ? '💳 Credit Card' : '📦 Product'}
                    </Badge>
                  </div>

                  {item.itemType === 'card' ? (
                    <>
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-extrabold text-[#617389] uppercase">Card</p>
                        <p className="text-xs font-extrabold font-mono text-[#232931]">{item.card?.maskedCard || 'N/A'}</p>
                      </div>
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-extrabold text-[#617389] uppercase">Country</p>
                        <p className="text-xs font-bold text-[#232931]">{item.card?.country || 'N/A'}</p>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-extrabold text-[#617389] uppercase">Product</p>
                        <p className="text-xs font-extrabold text-[#232931]">{item.variant?.product?.name || item.variant?.name || 'N/A'}</p>
                      </div>
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-extrabold text-[#617389] uppercase">Option</p>
                        <p className="text-xs font-bold text-[#232931]">{item.variant?.name}</p>
                      </div>
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-extrabold text-[#617389] uppercase">Quantity</p>
                        <p className="text-xs font-bold text-[#232931]">{item.quantity}</p>
                      </div>
                    </>
                  )}

                  <div className="flex items-center justify-between border-t-2 border-dashed border-[#cbd5e1] pt-2.5 text-xs">
                    <span className="font-bold text-[#617389]">Unit: <strong className="text-[#232931]">${(item.price / 100).toFixed(2)}</strong></span>
                    <span className="font-black text-[#f05d30]">Total: ${((item.price * item.quantity) / 100).toFixed(2)}</span>
                  </div>

                  {(order.status === 'fulfilled' || order.status === 'paid' || order.status === 'delivering' || order.status === 'replaced') && (item.stockItem || (item.itemType === 'card' && item.card)) && (
                    <button 
                      className="gui-btn gui-btn-blue w-full text-sm h-10"
                      onClick={() => setViewingStockIdx(idx)}
                      data-testid={`button-view-stock-${idx}`}
                    >
                      View stock
                    </button>
                  )}
                  {order.status === 'pending' && (
                    <p className="gui-alert gui-alert-info px-3 py-1.5 text-xs text-center font-bold">Awaiting payment confirmation</p>
                  )}
                  {order.status === 'unpaid' && (
                    <p className="gui-alert gui-alert-error px-3 py-1.5 text-xs text-center font-bold">Order cancelled</p>
                  )}
                </div>
              ))}
            </TabsContent>
          </Tabs>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function BalanceTab({ user }: { user: any }) {
  const { redeemCode } = useWallet();
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [giftCardCode, setGiftCardCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [showCryptoModal, setShowCryptoModal] = useState(false);

  const handleRedeem = () => {
    if (!giftCardCode.trim()) return;
    setLoading(true);
    redeemCode.mutate(giftCardCode, {
      onSuccess: () => { setGiftCardCode(""); setLoading(false); },
      onError: () => setLoading(false)
    });
  };

  return (
    <div className="space-y-6">
      <Card className="gui-panel-gold">
        <CardContent className="p-5 sm:p-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="font-extrabold text-[#232931]">Current Balance</span>
            <span className="font-display text-3xl font-bold text-[#232931]">${(user.balance / 100).toFixed(2)}</span>
          </div>
        </CardContent>
      </Card>

      <div className="gui-alert gui-alert-warning p-4">
        <p className="text-sm font-semibold">
          Balance decays at 0.7% per hour of your current balance to keep purchasing fair for everyone.
        </p>
      </div>

      <Card className="gui-panel overflow-hidden">
        <CardHeader className="border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b]">
          <CardTitle className="font-display text-lg text-[#232931]">Top Up Balance</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5 p-5 sm:p-6">
          <div>
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-[#232931] mb-2">Amount to charge</h3>
            <Input 
              className="gui-input h-12"
              placeholder="amount to charge in $" 
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              data-testid="input-charge-amount"
            />
          </div>

          <button 
            className="gui-btn gui-btn-orange w-full h-12 text-sm gap-2"
            onClick={() => {
              if (!amount || parseFloat(amount) < 0.50) {
                toast({ title: "Error", description: "Minimum top-up is $0.50", variant: "destructive" });
                return;
              }
              setShowCryptoModal(true);
            }}
            data-testid="button-charge"
          >
            <SiBitcoin className="h-4 w-4" />
            Top Up with Crypto
          </button>
        </CardContent>
      </Card>

      <Card className="gui-panel overflow-hidden">
        <CardHeader className="border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b]">
          <CardTitle className="font-display text-lg text-[#232931]">Redeem Gift Card</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 p-5 sm:p-6">
          <div>
            <label className="text-xs font-extrabold uppercase tracking-wide text-[#232931] mb-2 block">Gift Card Code</label>
            <Input 
              className="gui-input h-12 font-mono"
              placeholder="XXXX-XXXX-XXXX-XXXX" 
              value={giftCardCode}
              onChange={(e) => setGiftCardCode(e.target.value.toUpperCase())}
              data-testid="input-gift-card"
            />
          </div>
          <button 
            className="gui-btn gui-btn-blue w-full h-12 text-sm gap-2 disabled:opacity-50"
            onClick={handleRedeem}
            disabled={loading || !giftCardCode.trim()}
            data-testid="button-redeem-gift-card"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
            Redeem
          </button>
        </CardContent>
      </Card>

      <CryptoPaymentModal
        open={showCryptoModal}
        onOpenChange={setShowCryptoModal}
        total={Math.round(parseFloat(amount || "0") * 100)}
        purpose="deposit"
        onSuccess={() => {
          setShowCryptoModal(false);
          setAmount("");
          queryClient.invalidateQueries({ queryKey: ["/api/user"] });
        }}
      />
    </div>
  );
}
