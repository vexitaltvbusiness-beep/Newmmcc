import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Check,
  ExternalLink,
  Gift,
  Loader2,
  Megaphone,
  MessageSquare,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { apiFetch } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatDateTime } from "@/lib/date-utils";

export interface TelegramCustomButton {
  label: string;
  url: string;
}

export interface TelegramDropsConfig {
  brandName: string;
  botUsername: string;
  requiredChannelId: string;
  requiredChannelTitle: string;
  requiredChannelUrl: string;
  requiredGroupId: string;
  requiredGroupUrl: string;
  channelAdminIds: string;
  requireChannelMembership: boolean;
  requireGroupMembership: boolean;
  requireNameKeyword: boolean;
  requiredNameKeyword: string;
  suspensionDays: number;
  dropsEnabled: boolean;
  dailyRewardsEnabled: boolean;
  referralsEnabled: boolean;
  claimLimitPerWindow: number;
  claimWindowHours: number;
  referralBonusClaims: number;
  dailyRewardCents: number;
  dailyReferralExtraCents: number;
  dailyReferralStartBonusCents: number;
  autoPostRestock: boolean;
  autoPostTemplate: string;
  postClaimNoticeToChannel: boolean;
  claimNoticeTemplate: string;
  channelPostButtonLabel: string;
  channelPostButtonUrl: string;
  channelPostsSilent: boolean;
  channelProtectContent: boolean;
  welcomeMessage: string;
  dropDeliveryHeader: string;
  dropDeliveryFooter: string;
  emptyDropsMessage: string;
  limitReachedMessage: string;
  btnDailyReward: string;
  btnDailyReferrals: string;
  btnClaimDrops: string;
  btnCreditStatus: string;
  btnJoinChannel: string;
  customButtons: TelegramCustomButton[];
}

interface DropItemRow {
  id: number;
  licenseKey: string;
  createdByChatId: string | null;
  claimedChatId: string | null;
  claimedAt: string | null;
  createdAt: string;
}

interface BroadcastLogEntry {
  id: string;
  message: string;
  buttonLabel?: string;
  buttonUrl?: string;
  channelId: string;
  messageId?: number;
  pinned?: boolean;
  sentAt: string;
  sentBy?: string;
}

interface ConnectionStatus {
  botTokenConfigured: boolean;
  channelConfigured: boolean;
  connected: boolean;
  bot?: { id: number; username?: string; firstName: string };
  channel?: { id: string; title?: string; username?: string; type: string; memberCount: number | null };
  error?: string;
}

type StudioTab = "channel" | "rewards" | "messages" | "broadcast" | "inventory";

const PLACEHOLDER_TOKENS = [
  "{brandName}",
  "{keyword}",
  "{dailyReward}",
  "{referralBonus}",
  "{claimLimit}",
  "{windowHours}",
  "{addedCount}",
  "{availableCount}",
  "{remaining}",
];

export function TelegramDropsStudio() {
  const { toast } = useToast();
  const qc = useQueryClient();

  const [tab, setTab] = useState<StudioTab>("channel");
  const [draft, setDraft] = useState<TelegramDropsConfig | null>(null);
  const [dirty, setDirty] = useState(false);

  // Inventory filters & upload states
  const [inventoryFilter, setInventoryFilter] = useState<"all" | "available" | "claimed">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [dropFile, setDropFile] = useState<File | null>(null);
  const [pastedDrops, setPastedDrops] = useState("");
  const [announceOnAdd, setAnnounceOnAdd] = useState(false);
  const [confirmClearScope, setConfirmClearScope] = useState<"claimed" | "unclaimed" | null>(null);

  // Broadcast composer states
  const [broadcastMessage, setBroadcastMessage] = useState("");
  const [broadcastBtnLabel, setBroadcastBtnLabel] = useState("");
  const [broadcastBtnUrl, setBroadcastBtnUrl] = useState("");
  const [broadcastSilent, setBroadcastSilent] = useState(false);
  const [broadcastProtect, setBroadcastProtect] = useState(false);
  const [broadcastPin, setBroadcastPin] = useState(false);

  // Connection diagnostics
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus | null>(null);

  const { data: configRes, isLoading: configLoading } = useQuery<{
    config: TelegramDropsConfig;
    botTokenConfigured: boolean;
  }>({
    queryKey: ["/api/admin/telegram-drops/config"],
    queryFn: async () => {
      const r = await apiFetch("/api/admin/telegram-drops/config");
      const body = await r.json();
      if (!r.ok) throw new Error(body.message || "Failed to load Telegram configuration");
      return body;
    },
  });

  useEffect(() => {
    if (configRes?.config && !dirty) {
      setDraft(configRes.config);
      setBroadcastSilent(configRes.config.channelPostsSilent);
      setBroadcastProtect(configRes.config.channelProtectContent);
      setBroadcastBtnLabel(configRes.config.channelPostButtonLabel);
      setBroadcastBtnUrl(configRes.config.channelPostButtonUrl);
    }
  }, [configRes, dirty]);

  const { data: inventory, isLoading: inventoryLoading } = useQuery<{
    total: number;
    available: number;
    claimed: number;
    items: DropItemRow[];
    broadcastHistory: BroadcastLogEntry[];
  }>({
    queryKey: ["/api/admin/telegram-drops", inventoryFilter, searchQuery],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("filter", inventoryFilter);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      const r = await apiFetch(`/api/admin/telegram-drops?${params.toString()}`);
      const body = await r.json();
      if (!r.ok) throw new Error(body.message || "Failed to load drop inventory");
      return body;
    },
  });

  const updateField = <K extends keyof TelegramDropsConfig>(key: K, value: TelegramDropsConfig[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  };

  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("Settings not loaded");
      const r = await apiFetch("/api/admin/telegram-drops/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.message || "Failed to save settings");
      return body as { config: TelegramDropsConfig; botTokenConfigured: boolean };
    },
    onSuccess: (res) => {
      setDraft(res.config);
      setDirty(false);
      qc.invalidateQueries({ queryKey: ["/api/admin/telegram-drops/config"] });
      qc.invalidateQueries({ queryKey: ["/api/telegram/config"] });
      toast({ title: "Channel settings saved", description: "Changes apply immediately to the Telegram bot and website links." });
    },
    onError: (err: Error) => {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    },
  });

  const testConnectionMutation = useMutation({
    mutationFn: async () => {
      if (dirty && draft) {
        await apiFetch("/api/admin/telegram-drops/config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draft),
        });
        setDirty(false);
      }
      const r = await apiFetch("/api/admin/telegram-drops/test-connection", { method: "POST" });
      return (await r.json()) as ConnectionStatus;
    },
    onSuccess: (status) => {
      setConnectionStatus(status);
      if (status.connected) {
        toast({
          title: "Telegram channel connected",
          description: status.channel?.title
            ? `Connected to ${status.channel.title} (${status.channel.memberCount ?? "?"} members)`
            : "Bot and channel verified.",
        });
      } else {
        toast({
          title: "Channel check incomplete",
          description: status.error || "Check your bot token and channel ID.",
          variant: "destructive",
        });
      }
    },
    onError: (err: Error) => {
      toast({ title: "Connection check failed", description: err.message, variant: "destructive" });
    },
  });

  const broadcastMutation = useMutation({
    mutationFn: async () => {
      if (!broadcastMessage.trim()) throw new Error("Enter a message to post.");
      const r = await apiFetch("/api/admin/telegram-drops/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: broadcastMessage,
          buttonLabel: broadcastBtnLabel.trim() || undefined,
          buttonUrl: broadcastBtnUrl.trim() || undefined,
          silent: broadcastSilent,
          protectContent: broadcastProtect,
          pin: broadcastPin,
        }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.message || "Broadcast failed.");
      return body;
    },
    onSuccess: () => {
      setBroadcastMessage("");
      qc.invalidateQueries({ queryKey: ["/api/admin/telegram-drops"] });
      toast({ title: "Posted to Telegram drops channel", description: broadcastPin ? "Message sent and pinned." : "Message sent." });
    },
    onError: (err: Error) => {
      toast({ title: "Channel post failed", description: err.message, variant: "destructive" });
    },
  });

  const uploadFileMutation = useMutation({
    mutationFn: async () => {
      if (!dropFile) throw new Error("Choose a .txt or .csv file first.");
      const url = announceOnAdd ? "/api/admin/telegram-drops?announce=1" : "/api/admin/telegram-drops";
      const response = await apiFetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: dropFile,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Drop upload failed.");
      return result;
    },
    onSuccess: (result) => {
      const extra = result.announced
        ? " Announced to channel."
        : result.announceError
          ? ` Channel notice failed: ${result.announceError}`
          : "";
      toast({
        title: `Added ${result.addedCount} drop${result.addedCount === 1 ? "" : "s"}`,
        description: `${result.skippedCount ? `${result.skippedCount} duplicate(s) skipped.` : "Inventory updated."}${extra}`,
      });
      setDropFile(null);
      qc.invalidateQueries({ queryKey: ["/api/admin/telegram-drops"] });
    },
    onError: (error: Error) => toast({
      title: "Upload failed",
      description: error.message,
      variant: "destructive",
    }),
  });

  const pasteDropsMutation = useMutation({
    mutationFn: async () => {
      if (!pastedDrops.trim()) throw new Error("Paste at least one drop line first.");
      const response = await apiFetch("/api/admin/telegram-drops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: pastedDrops, announce: announceOnAdd }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Failed to add drops.");
      return result;
    },
    onSuccess: (result) => {
      const extra = result.announced
        ? " Announced to channel."
        : result.announceError
          ? ` Channel notice failed: ${result.announceError}`
          : "";
      toast({
        title: `Added ${result.addedCount} drop${result.addedCount === 1 ? "" : "s"}`,
        description: `${result.skippedCount ? `${result.skippedCount} duplicate(s) skipped.` : "Inventory updated."}${extra}`,
      });
      setPastedDrops("");
      qc.invalidateQueries({ queryKey: ["/api/admin/telegram-drops"] });
    },
    onError: (error: Error) => toast({
      title: "Could not add drops",
      description: error.message,
      variant: "destructive",
    }),
  });

  const deleteDropMutation = useMutation({
    mutationFn: async (id: number) => {
      const r = await apiFetch(`/api/admin/telegram-drops/${id}`, { method: "DELETE" });
      const body = await r.json();
      if (!r.ok) throw new Error(body.message || "Delete failed");
      return body;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/telegram-drops"] });
      toast({ title: "Drop removed" });
    },
    onError: (err: Error) => toast({ title: "Delete failed", description: err.message, variant: "destructive" }),
  });

  const clearDropsMutation = useMutation({
    mutationFn: async (scope: "claimed" | "unclaimed") => {
      const r = await apiFetch("/api/admin/telegram-drops/clear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.message || "Clear failed");
      return body as { deletedCount: number };
    },
    onSuccess: (res, scope) => {
      setConfirmClearScope(null);
      qc.invalidateQueries({ queryKey: ["/api/admin/telegram-drops"] });
      toast({ title: `Removed ${res.deletedCount} ${scope} drop(s)` });
    },
    onError: (err: Error) => toast({ title: "Clear failed", description: err.message, variant: "destructive" }),
  });

  if (configLoading || !draft) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  const tabs: Array<{ id: StudioTab; label: string; Icon: any }> = [
    { id: "channel", label: "Channel & Gates", Icon: ShieldCheck },
    { id: "rewards", label: "Rewards & Limits", Icon: Settings },
    { id: "messages", label: "Bot Menu & Copy", Icon: MessageSquare },
    { id: "broadcast", label: "Broadcast & Auto-Post", Icon: Megaphone },
    { id: "inventory", label: `Drops (${inventory?.available ?? 0})`, Icon: Gift },
  ];

  const addCustomButton = () => {
    if ((draft.customButtons?.length ?? 0) >= 4) return;
    updateField("customButtons", [...(draft.customButtons ?? []), { label: "Visit Store", url: "https://" }]);
  };

  const updateCustomButton = (index: number, patch: Partial<TelegramCustomButton>) => {
    const next = [...(draft.customButtons ?? [])];
    next[index] = { ...next[index], ...patch };
    updateField("customButtons", next);
  };

  const removeCustomButton = (index: number) => {
    updateField(
      "customButtons",
      (draft.customButtons ?? []).filter((_, idx) => idx !== index),
    );
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      {/* Header + Save & Connection Controls */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-black text-white">Telegram Drops Channel</h2>
            <Badge
              variant="outline"
              className={
                configRes?.botTokenConfigured
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-500/40 bg-amber-500/15 text-amber-300"
              }
            >
              {configRes?.botTokenConfigured ? "Bot Token Configured" : "Bot Token Missing (Env)"}
            </Badge>
            {connectionStatus?.connected && (
              <Badge variant="outline" className="border-sky-500/40 bg-sky-500/15 text-sky-300">
                Channel Connected
                {connectionStatus.channel?.memberCount !== null && connectionStatus.channel?.memberCount !== undefined
                  ? ` · ${connectionStatus.channel.memberCount} members`
                  : ""}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-white/50">
            Customize channel gates, claim limits, daily rewards, bot menus, broadcasts, and drop inventory.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => testConnectionMutation.mutate()}
            disabled={testConnectionMutation.isPending}
            className="border-white/15 bg-black/40 text-white hover:bg-white/10"
            data-testid="button-test-telegram-channel"
          >
            {testConnectionMutation.isPending ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-1.5 h-4 w-4" />
            )}
            Test Connection
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => saveConfigMutation.mutate()}
            disabled={saveConfigMutation.isPending || !dirty}
            data-testid="button-save-telegram-config"
          >
            {saveConfigMutation.isPending ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <Check className="mr-1.5 h-4 w-4" />
            )}
            {dirty ? "Save Changes" : "Saved"}
          </Button>
        </div>
      </div>

      {/* Diagnostic Banner when tested */}
      {connectionStatus && (
        <div
          className={`rounded-xl border p-3 text-xs ${
            connectionStatus.connected
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
              : "border-amber-500/30 bg-amber-500/10 text-amber-200"
          }`}
        >
          {connectionStatus.connected ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                Connected to <strong>{connectionStatus.channel?.title || draft.requiredChannelTitle}</strong> (
                <code>{connectionStatus.channel?.id}</code> · {connectionStatus.channel?.type}) via{" "}
                <strong>@{connectionStatus.bot?.username || draft.botUsername}</strong>
              </span>
              {connectionStatus.channel?.memberCount !== null && (
                <span className="font-bold">{connectionStatus.channel?.memberCount} members</span>
              )}
            </div>
          ) : (
            <span>
              <strong>Status check:</strong> {connectionStatus.error}
            </span>
          )}
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap gap-2 rounded-xl border border-white/10 bg-[#111] p-1.5">
        {tabs.map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              data-testid={`tab-telegram-${id}`}
              className={`flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold transition ${
                active
                  ? "bg-primary text-primary-foreground shadow"
                  : "text-white/60 hover:bg-white/5 hover:text-white"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Channel & Gates */}
      {tab === "channel" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card className="border-white/10 bg-[#111]">
            <CardHeader>
              <CardTitle className="text-base text-white">Channel & Bot Identity</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Brand Name</label>
                  <Input
                    value={draft.brandName}
                    onChange={(e) => updateField("brandName", e.target.value)}
                    placeholder="FoxyCards"
                    className="border-white/10 bg-black/40 text-white"
                    data-testid="input-tg-brand-name"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Bot Username (without @)</label>
                  <Input
                    value={draft.botUsername}
                    onChange={(e) => updateField("botUsername", e.target.value.replace(/^@+/, ""))}
                    placeholder="OmniMarketCCBot"
                    className="border-white/10 bg-black/40 text-white"
                    data-testid="input-tg-bot-username"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Drops Channel ID</label>
                  <Input
                    value={draft.requiredChannelId}
                    onChange={(e) => updateField("requiredChannelId", e.target.value)}
                    placeholder="@yourchannel or -1001234567890"
                    className="border-white/10 bg-black/40 text-white font-mono text-xs"
                    data-testid="input-tg-channel-id"
                  />
                  <p className="mt-1 text-[11px] text-white/40">Bot must be added as channel admin.</p>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Channel Display Title</label>
                  <Input
                    value={draft.requiredChannelTitle}
                    onChange={(e) => updateField("requiredChannelTitle", e.target.value)}
                    placeholder="FoxyCards Drops Channel"
                    className="border-white/10 bg-black/40 text-white"
                    data-testid="input-tg-channel-title"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Drops Channel Invite URL</label>
                <Input
                  value={draft.requiredChannelUrl}
                  onChange={(e) => updateField("requiredChannelUrl", e.target.value)}
                  placeholder="https://t.me/+..."
                  className="border-white/10 bg-black/40 text-white"
                  data-testid="input-tg-channel-url"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Required Group ID (optional)</label>
                  <Input
                    value={draft.requiredGroupId}
                    onChange={(e) => updateField("requiredGroupId", e.target.value)}
                    placeholder="-100..."
                    className="border-white/10 bg-black/40 text-white font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Group Invite URL</label>
                  <Input
                    value={draft.requiredGroupUrl}
                    onChange={(e) => updateField("requiredGroupUrl", e.target.value)}
                    placeholder="https://t.me/+..."
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">
                  Authorized Telegram Admin Chat IDs (comma-separated)
                </label>
                <Input
                  value={draft.channelAdminIds}
                  onChange={(e) => updateField("channelAdminIds", e.target.value)}
                  placeholder="123456789, 987654321"
                  className="border-white/10 bg-black/40 text-white font-mono text-xs"
                />
                <p className="mt-1 text-[11px] text-white/40">
                  Telegram users who can upload drop `.txt`/`.csv` files directly to the bot.
                </p>
              </div>
            </CardContent>
          </Card>

          <Card className="border-white/10 bg-[#111]">
            <CardHeader>
              <CardTitle className="text-base text-white">Channel Features & Access Gates</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {(
                [
                  ["dropsEnabled", "Drops Claiming Enabled", "Allow members to claim free drops with /claim or the bot menu."],
                  ["dailyRewardsEnabled", "Daily Balance Rewards Enabled", "Award daily wallet credit to eligible linked members."],
                  ["referralsEnabled", "Referral Bonuses Enabled", "Grant bonus drop claims & cash bonuses for referrals."],
                  ["requireChannelMembership", "Require Channel Join Gate", "Block bot commands unless user is a member of the Drops Channel ID."],
                  ["requireGroupMembership", "Require Group Join Gate", "Require joining the community group before claiming drops."],
                  ["requireNameKeyword", "Require Name Tag in Telegram Profile", "Users must include the required keyword in their Telegram first/last name."],
                ] as const
              ).map(([key, title, desc]) => (
                <div key={key} className="flex items-center justify-between gap-4 rounded-xl border border-white/10 bg-black/30 p-3">
                  <div>
                    <p className="text-sm font-bold text-white">{title}</p>
                    <p className="text-xs text-white/50">{desc}</p>
                  </div>
                  <Switch
                    checked={Boolean(draft[key])}
                    onCheckedChange={(checked) => updateField(key, checked)}
                    data-testid={`switch-tg-${key}`}
                  />
                </div>
              ))}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Required Name Keyword</label>
                  <Input
                    value={draft.requiredNameKeyword}
                    onChange={(e) => updateField("requiredNameKeyword", e.target.value)}
                    placeholder="FoxyCards"
                    disabled={!draft.requireNameKeyword}
                    className="border-white/10 bg-black/40 text-white"
                    data-testid="input-tg-name-keyword"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Name Removal Suspension (days)</label>
                  <Input
                    type="number"
                    min={0}
                    max={90}
                    value={draft.suspensionDays}
                    onChange={(e) => updateField("suspensionDays", Math.max(0, Math.min(90, Number(e.target.value) || 0)))}
                    className="border-white/10 bg-black/40 text-white"
                    data-testid="input-tg-suspension-days"
                  />
                  <p className="mt-1 text-[11px] text-white/40">Set to 0 to disable auto-suspension.</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 2: Rewards & Limits */}
      {tab === "rewards" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card className="border-white/10 bg-[#111]">
            <CardHeader>
              <CardTitle className="text-base text-white">Drop Claim Limits</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Base Claims Allowed per Window</label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={draft.claimLimitPerWindow}
                  onChange={(e) => updateField("claimLimitPerWindow", Math.max(1, Math.min(50, Number(e.target.value) || 1)))}
                  className="border-white/10 bg-black/40 text-white"
                  data-testid="input-tg-claim-limit"
                />
                <p className="mt-1 text-xs text-white/45">
                  Number of drops a member can claim per cooldown window before referral bonuses apply.
                </p>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Claim Cooldown Window (hours)</label>
                <Input
                  type="number"
                  min={1}
                  max={720}
                  value={draft.claimWindowHours}
                  onChange={(e) => updateField("claimWindowHours", Math.max(1, Math.min(720, Number(e.target.value) || 24)))}
                  className="border-white/10 bg-black/40 text-white"
                  data-testid="input-tg-claim-window-hours"
                />
                <p className="mt-1 text-xs text-white/45">Default is 24 hours.</p>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Extra Drop Claims per Confirmed Referral</label>
                <Input
                  type="number"
                  min={0}
                  max={20}
                  value={draft.referralBonusClaims}
                  onChange={(e) => updateField("referralBonusClaims", Math.max(0, Math.min(20, Number(e.target.value) || 0)))}
                  className="border-white/10 bg-black/40 text-white"
                  data-testid="input-tg-referral-bonus-claims"
                />
              </div>
            </CardContent>
          </Card>

          <Card className="border-white/10 bg-[#111]">
            <CardHeader>
              <CardTitle className="text-base text-white">Daily & Referral Payouts (Cents)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-semibold text-white/70">Daily Qualifying Reward (cents)</label>
                  <span className="text-xs font-bold text-emerald-400">
                    ${(draft.dailyRewardCents / 100).toFixed(2)} / day
                  </span>
                </div>
                <Input
                  type="number"
                  min={0}
                  max={10000}
                  value={draft.dailyRewardCents}
                  onChange={(e) => updateField("dailyRewardCents", Math.max(0, Math.min(10000, Number(e.target.value) || 0)))}
                  className="border-white/10 bg-black/40 text-white"
                  data-testid="input-tg-daily-reward-cents"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-semibold text-white/70">Referred User Extra Daily Bonus (cents)</label>
                  <span className="text-xs font-bold text-emerald-400">
                    +${(draft.dailyReferralExtraCents / 100).toFixed(2)} / day
                  </span>
                </div>
                <Input
                  type="number"
                  min={0}
                  max={5000}
                  value={draft.dailyReferralExtraCents}
                  onChange={(e) => updateField("dailyReferralExtraCents", Math.max(0, Math.min(5000, Number(e.target.value) || 0)))}
                  className="border-white/10 bg-black/40 text-white"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-semibold text-white/70">One-Time New Referral Bonus (cents)</label>
                  <span className="text-xs font-bold text-emerald-400">
                    ${(draft.dailyReferralStartBonusCents / 100).toFixed(2)} / referral
                  </span>
                </div>
                <Input
                  type="number"
                  min={0}
                  max={10000}
                  value={draft.dailyReferralStartBonusCents}
                  onChange={(e) => updateField("dailyReferralStartBonusCents", Math.max(0, Math.min(10000, Number(e.target.value) || 0)))}
                  className="border-white/10 bg-black/40 text-white"
                />
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 3: Bot Menu & Copy */}
      {tab === "messages" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card className="border-white/10 bg-[#111]">
            <CardHeader>
              <CardTitle className="text-base text-white">Customizable Bot Messages</CardTitle>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {PLACEHOLDER_TOKENS.map((tok) => (
                  <button
                    key={tok}
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(tok).catch(() => {});
                      toast({ title: `Copied ${tok}`, description: "Paste into any message template." });
                    }}
                    className="rounded border border-white/15 bg-black/40 px-2 py-0.5 font-mono text-[11px] text-amber-300 hover:bg-white/10"
                  >
                    {tok}
                  </button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Welcome Message (/start)</label>
                <Textarea
                  rows={5}
                  value={draft.welcomeMessage}
                  onChange={(e) => updateField("welcomeMessage", e.target.value)}
                  className="border-white/10 bg-black/40 text-white font-mono text-xs"
                  data-testid="textarea-tg-welcome-message"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Drop Header</label>
                  <Input
                    value={draft.dropDeliveryHeader}
                    onChange={(e) => updateField("dropDeliveryHeader", e.target.value)}
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Drop Footer</label>
                  <Input
                    value={draft.dropDeliveryFooter}
                    onChange={(e) => updateField("dropDeliveryFooter", e.target.value)}
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Empty Stock Message</label>
                <Textarea
                  rows={2}
                  value={draft.emptyDropsMessage}
                  onChange={(e) => updateField("emptyDropsMessage", e.target.value)}
                  className="border-white/10 bg-black/40 text-white text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Claim Limit Reached Message</label>
                <Textarea
                  rows={2}
                  value={draft.limitReachedMessage}
                  onChange={(e) => updateField("limitReachedMessage", e.target.value)}
                  className="border-white/10 bg-black/40 text-white text-xs"
                />
              </div>
            </CardContent>
          </Card>

          <Card className="border-white/10 bg-[#111]">
            <CardHeader>
              <CardTitle className="text-base text-white">Bot Menu Buttons & Custom Links</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Daily Reward Button</label>
                  <Input
                    value={draft.btnDailyReward}
                    onChange={(e) => updateField("btnDailyReward", e.target.value)}
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Referrals Button</label>
                  <Input
                    value={draft.btnDailyReferrals}
                    onChange={(e) => updateField("btnDailyReferrals", e.target.value)}
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Claim Drops Button</label>
                  <Input
                    value={draft.btnClaimDrops}
                    onChange={(e) => updateField("btnClaimDrops", e.target.value)}
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Credit Status Button</label>
                  <Input
                    value={draft.btnCreditStatus}
                    onChange={(e) => updateField("btnCreditStatus", e.target.value)}
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Join Channel Button</label>
                <Input
                  value={draft.btnJoinChannel}
                  onChange={(e) => updateField("btnJoinChannel", e.target.value)}
                  className="border-white/10 bg-black/40 text-white"
                />
              </div>

              <div className="border-t border-white/10 pt-4">
                <div className="mb-3 flex items-center justify-between">
                  <div>
                    <p className="text-sm font-bold text-white">Custom Inline URL Buttons</p>
                    <p className="text-xs text-white/45">Add up to 4 extra buttons (Store, Vouches, Support, Mirrors).</p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={addCustomButton}
                    disabled={(draft.customButtons?.length ?? 0) >= 4}
                    className="border-white/15 bg-black/40 text-white"
                    data-testid="button-add-custom-tg-btn"
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" /> Add Button
                  </Button>
                </div>

                <div className="space-y-2.5">
                  {(draft.customButtons ?? []).length === 0 ? (
                    <p className="rounded-lg border border-dashed border-white/10 p-3 text-center text-xs text-white/40">
                      No custom buttons added yet.
                    </p>
                  ) : (
                    (draft.customButtons ?? []).map((btn, idx) => (
                      <div key={idx} className="flex flex-col gap-2 rounded-lg border border-white/10 bg-black/30 p-2.5 sm:flex-row sm:items-center">
                        <Input
                          value={btn.label}
                          onChange={(e) => updateCustomButton(idx, { label: e.target.value })}
                          placeholder="Button Label"
                          className="border-white/10 bg-black/40 text-white sm:w-40"
                        />
                        <Input
                          value={btn.url}
                          onChange={(e) => updateCustomButton(idx, { url: e.target.value })}
                          placeholder="https://..."
                          className="border-white/10 bg-black/40 text-white flex-1"
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          onClick={() => removeCustomButton(idx)}
                          className="text-red-400 hover:bg-red-500/10 hover:text-red-300"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* TAB 4: Broadcast & Auto-Post */}
      {tab === "broadcast" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card className="border-white/10 bg-[#111]">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base text-white">
                <Send className="h-4 w-4 text-primary" />
                Post to Telegram Drops Channel
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 border-white/15 bg-black/30 text-xs text-white/80"
                  onClick={() =>
                    setBroadcastMessage(
                      `🔥 *Drop Alert — ${draft.brandName}*\n\nFresh drops are live right now! Tap below to claim yours.`,
                    )
                  }
                >
                  Drop Alert Preset
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 border-white/15 bg-black/30 text-xs text-white/80"
                  onClick={() =>
                    setBroadcastMessage(
                      `💸 *Daily Reward Reminder*\n\nKeep *${draft.requiredNameKeyword}* in your Telegram name and link your account to earn $${(draft.dailyRewardCents / 100).toFixed(2)} daily!`,
                    )
                  }
                >
                  Daily Reward Preset
                </Button>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-white/70">Channel Post Message (Markdown)</label>
                <Textarea
                  rows={5}
                  value={broadcastMessage}
                  onChange={(e) => setBroadcastMessage(e.target.value)}
                  placeholder="Write an announcement or drop post to send to your Telegram drops channel..."
                  className="border-white/10 bg-black/40 text-white"
                  data-testid="textarea-tg-broadcast-message"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Inline Button Label (optional)</label>
                  <Input
                    value={broadcastBtnLabel}
                    onChange={(e) => setBroadcastBtnLabel(e.target.value)}
                    placeholder="🎁 Claim Drops"
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Inline Button URL (blank = bot claim)</label>
                  <Input
                    value={broadcastBtnUrl}
                    onChange={(e) => setBroadcastBtnUrl(e.target.value)}
                    placeholder={`https://t.me/${draft.botUsername || "bot"}?start=claim`}
                    className="border-white/10 bg-black/40 text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-xs text-white">
                  <span>Silent</span>
                  <Switch checked={broadcastSilent} onCheckedChange={setBroadcastSilent} />
                </label>
                <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-xs text-white">
                  <span>Protect</span>
                  <Switch checked={broadcastProtect} onCheckedChange={setBroadcastProtect} />
                </label>
                <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-xs text-white">
                  <span className="flex items-center gap-1"><Pin className="h-3 w-3" /> Pin</span>
                  <Switch checked={broadcastPin} onCheckedChange={setBroadcastPin} />
                </label>
              </div>

              <Button
                type="button"
                onClick={() => broadcastMutation.mutate()}
                disabled={broadcastMutation.isPending || !broadcastMessage.trim()}
                className="w-full"
                data-testid="button-send-tg-broadcast"
              >
                {broadcastMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Send className="mr-2 h-4 w-4" />
                )}
                Send Post to Channel
              </Button>
            </CardContent>
          </Card>

          <div className="space-y-5">
            <Card className="border-white/10 bg-[#111]">
              <CardHeader>
                <CardTitle className="text-base text-white">Automated Channel Posting</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 p-3">
                  <div>
                    <p className="text-sm font-bold text-white">Auto-Post on Restock</p>
                    <p className="text-xs text-white/50">Post to channel whenever new drops are uploaded or pasted.</p>
                  </div>
                  <Switch
                    checked={draft.autoPostRestock}
                    onCheckedChange={(v) => updateField("autoPostRestock", v)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Restock Announcement Template</label>
                  <Textarea
                    rows={3}
                    value={draft.autoPostTemplate}
                    onChange={(e) => updateField("autoPostTemplate", e.target.value)}
                    className="border-white/10 bg-black/40 text-white font-mono text-xs"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 p-3">
                  <div>
                    <p className="text-sm font-bold text-white">Post Live Claim Ticker</p>
                    <p className="text-xs text-white/50">Post remaining inventory notice when a user claims a drop.</p>
                  </div>
                  <Switch
                    checked={draft.postClaimNoticeToChannel}
                    onCheckedChange={(v) => updateField("postClaimNoticeToChannel", v)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-white/70">Claim Ticker Template</label>
                  <Input
                    value={draft.claimNoticeTemplate}
                    onChange={(e) => updateField("claimNoticeTemplate", e.target.value)}
                    className="border-white/10 bg-black/40 text-white font-mono text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-white/70">Default Post Button Label</label>
                    <Input
                      value={draft.channelPostButtonLabel}
                      onChange={(e) => updateField("channelPostButtonLabel", e.target.value)}
                      className="border-white/10 bg-black/40 text-white"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-white/70">Default Post Button URL</label>
                    <Input
                      value={draft.channelPostButtonUrl}
                      onChange={(e) => updateField("channelPostButtonUrl", e.target.value)}
                      placeholder="Auto bot link if empty"
                      className="border-white/10 bg-black/40 text-white"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-xs text-white">
                    <span>Silent by Default</span>
                    <Switch
                      checked={draft.channelPostsSilent}
                      onCheckedChange={(v) => updateField("channelPostsSilent", v)}
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-xs text-white">
                    <span>Protect Content</span>
                    <Switch
                      checked={draft.channelProtectContent}
                      onCheckedChange={(v) => updateField("channelProtectContent", v)}
                    />
                  </label>
                </div>
              </CardContent>
            </Card>

            <Card className="border-white/10 bg-[#111]">
              <CardHeader>
                <CardTitle className="text-sm text-white">Recent Channel Broadcasts</CardTitle>
              </CardHeader>
              <CardContent>
                {(inventory?.broadcastHistory ?? []).length === 0 ? (
                  <p className="text-xs text-white/40">No channel posts sent from Admin yet.</p>
                ) : (
                  <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                    {(inventory?.broadcastHistory ?? []).map((entry) => (
                      <div key={entry.id} className="rounded-lg border border-white/10 bg-black/30 p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2 text-white/45">
                          <span>{entry.channelId}</span>
                          <span>{formatDateTime(entry.sentAt)}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-white/90">{entry.message}</p>
                        {entry.buttonLabel && (
                          <span className="mt-1.5 inline-flex items-center gap-1 rounded bg-white/10 px-2 py-0.5 text-[11px] text-sky-300">
                            <ExternalLink className="h-3 w-3" /> {entry.buttonLabel}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* TAB 5: Drop Inventory */}
      {tab === "inventory" && (
        <div className="space-y-5">
          <div className="grid grid-cols-3 gap-3">
            {[
              ["Available", inventory?.available ?? 0],
              ["Claimed", inventory?.claimed ?? 0],
              ["Total", inventory?.total ?? 0],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-white/10 bg-[#111] p-4">
                <p className="text-xs text-white/50">{label}</p>
                <p className="mt-1 text-2xl font-black text-white">{value}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Paste drops directly */}
            <Card className="border-white/10 bg-[#111]">
              <CardHeader>
                <CardTitle className="text-base text-white">Paste Drops</CardTitle>
                <p className="text-xs text-white/50">Enter one drop per line (max 1,000 characters per line).</p>
              </CardHeader>
              <CardContent className="space-y-3">
                <Textarea
                  rows={4}
                  value={pastedDrops}
                  onChange={(e) => setPastedDrops(e.target.value)}
                  placeholder={"DROP-LINE-1\nDROP-LINE-2"}
                  className="border-white/10 bg-black/40 text-white font-mono text-xs"
                  data-testid="textarea-paste-drops"
                />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs text-white/75">
                    <Switch checked={announceOnAdd} onCheckedChange={setAnnounceOnAdd} />
                    Announce restock to channel
                  </label>
                  <Button
                    type="button"
                    disabled={!pastedDrops.trim() || pasteDropsMutation.isPending}
                    onClick={() => pasteDropsMutation.mutate()}
                    data-testid="button-add-pasted-drops"
                  >
                    {pasteDropsMutation.isPending ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Plus className="mr-2 h-4 w-4" />
                    )}
                    Add Drops
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Upload TXT/CSV file */}
            <Card className="border-white/10 bg-[#111]">
              <CardHeader>
                <CardTitle className="text-base text-white">Upload TXT / CSV File</CardTitle>
                <p className="text-xs text-white/50">
                  Maximum 5 MB and 10,000 entries per upload. Duplicates are skipped; payment-card data is rejected.
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <Input
                  type="file"
                  accept=".txt,.csv,text/plain,text/csv"
                  onChange={(event) => setDropFile(event.target.files?.[0] ?? null)}
                  className="border-white/10 bg-black/30 text-white"
                />
                {dropFile && <p className="truncate text-xs text-white/50">{dropFile.name}</p>}
                <Button
                  disabled={!dropFile || uploadFileMutation.isPending}
                  onClick={() => uploadFileMutation.mutate()}
                  className="w-full sm:w-auto"
                >
                  {uploadFileMutation.isPending ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="mr-2 h-4 w-4" />
                  )}
                  Upload Drops File
                </Button>
              </CardContent>
            </Card>
          </div>

          {/* Searchable Inventory List */}
          <Card className="border-white/10 bg-[#111]">
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                {(["all", "available", "claimed"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setInventoryFilter(f)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold capitalize ${
                      inventoryFilter === f
                        ? "bg-primary text-primary-foreground"
                        : "bg-black/40 text-white/60 hover:text-white"
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-white/40" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search drop or chat ID..."
                    className="h-8 w-52 border-white/10 bg-black/40 pl-8 text-xs text-white"
                  />
                </div>

                {confirmClearScope ? (
                  <div className="flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-2 py-1 text-xs text-red-200">
                    <span>Clear {confirmClearScope}?</span>
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-6 px-2 text-xs"
                      disabled={clearDropsMutation.isPending}
                      onClick={() => clearDropsMutation.mutate(confirmClearScope)}
                    >
                      Confirm
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs text-white/70"
                      onClick={() => setConfirmClearScope(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 border-white/15 bg-black/30 text-xs text-white/75"
                      onClick={() => setConfirmClearScope("claimed")}
                      disabled={(inventory?.claimed ?? 0) === 0}
                    >
                      Clear Claimed
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 border-red-500/30 bg-red-500/10 text-xs text-red-300"
                      onClick={() => setConfirmClearScope("unclaimed")}
                      disabled={(inventory?.available ?? 0) === 0}
                    >
                      Clear Unclaimed
                    </Button>
                  </>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {inventoryLoading ? (
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
              ) : (inventory?.items ?? []).length === 0 ? (
                <p className="py-6 text-center text-xs text-white/40">No drops match the current filter.</p>
              ) : (
                <div className="max-h-96 overflow-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="border-white/10">
                        <TableHead className="text-white/60">Drop Value</TableHead>
                        <TableHead className="text-white/60">Status</TableHead>
                        <TableHead className="text-white/60">Claimed By / Added</TableHead>
                        <TableHead className="w-16 text-right text-white/60">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(inventory?.items ?? []).map((item) => {
                        const isClaimed = Boolean(item.claimedChatId || item.claimedAt);
                        return (
                          <TableRow key={item.id} className="border-white/10">
                            <TableCell className="max-w-md truncate font-mono text-xs text-white">
                              {item.licenseKey}
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                className={
                                  isClaimed
                                    ? "border-white/15 bg-white/5 text-white/60"
                                    : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                                }
                              >
                                {isClaimed ? "Claimed" : "Available"}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs text-white/55">
                              {isClaimed
                                ? `Chat ${item.claimedChatId || "—"} · ${item.claimedAt ? formatDateTime(item.claimedAt) : ""}`
                                : formatDateTime(item.createdAt)}
                            </TableCell>
                            <TableCell className="text-right">
                              {!isClaimed && (
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => deleteDropMutation.mutate(item.id)}
                                  disabled={deleteDropMutation.isPending}
                                  className="h-7 w-7 text-red-400 hover:bg-red-500/10 hover:text-red-300"
                                  aria-label={`Delete drop ${item.id}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
