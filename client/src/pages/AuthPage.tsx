import { useEffect, useState } from "react";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { CaptchaChallenge, useCaptcha } from "@/components/auth/CaptchaChallenge";
import { FoxyCardsLogo } from "@/components/FoxyCardsLogo";

const comicInputClass =
  "block h-11 w-full rounded-none border-[2.5px] border-black bg-[#efefef] px-3.5 text-sm font-semibold text-black placeholder:font-medium placeholder:text-neutral-500 transition-colors focus:border-[#0096d6] focus:bg-white focus:shadow-[3px_3px_0_#000] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60";

const comicLabelClass = "mb-1.5 block text-sm font-extrabold tracking-tight text-black";

function ComicBurstHeading({ title }: { title: string }) {
  return (
    <header className="mb-6 flex items-center justify-center pt-1">
      <div className="relative inline-flex items-center justify-center px-5 py-2">
        <svg
          aria-hidden="true"
          viewBox="0 0 24 64"
          className="pointer-events-none absolute -left-1 top-1/2 h-14 w-5 -translate-y-1/2 text-[#ffe000]"
          fill="none"
        >
          <path
            d="M18 4 C6 18, 6 46, 18 60"
            stroke="currentColor"
            strokeWidth="5"
            strokeLinecap="round"
            opacity="0.72"
          />
        </svg>

        <h1 className="comic-heading-text -rotate-2 whitespace-nowrap text-center text-[2.15rem] uppercase sm:text-[2.45rem]">
          {title}
        </h1>

        <svg
          aria-hidden="true"
          viewBox="0 0 24 64"
          className="pointer-events-none absolute -right-1 top-1/2 h-14 w-5 -translate-y-1/2 text-[#ffe000]"
          fill="none"
        >
          <path
            d="M6 4 C18 18, 18 46, 6 60"
            stroke="currentColor"
            strokeWidth="5"
            strokeLinecap="round"
            opacity="0.72"
          />
        </svg>
      </div>
    </header>
  );
}

function PasswordField({
  id,
  value,
  onChange,
  placeholder,
  autoComplete,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoComplete: string;
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <input
        id={id}
        className={`${comicInputClass} pr-11`}
        type={visible ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        disabled={disabled}
        required
      />
      <button
        type="button"
        aria-label="Toggle password visibility"
        onClick={() => setVisible((current) => !current)}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-neutral-700 hover:text-black focus:outline-none focus-visible:ring-2 focus-visible:ring-black"
      >
        {visible ? (
          <EyeOff className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Eye className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

function LoginForm({ onRegister }: { onRegister: () => void }) {
  const { login, isLoggingIn } = useAuth();
  const [, setLocation] = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await login({ email: email.trim().toLowerCase(), password, rememberMe });
      setLocation("/");
    } catch {
      // Login error toast is handled inside useAuth
    }
  }

  return (
    <>
      <ComicBurstHeading title="WELCOME BACK!" />

      <form className="space-y-4" onSubmit={submit}>
        <div>
          <label htmlFor="login-email" className={comicLabelClass}>
            Email Address
          </label>
          <input
            id="login-email"
            className={comicInputClass}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="e.g., hero@comicverse.com"
            autoComplete="email"
            required
            disabled={isLoggingIn}
          />
        </div>

        <div>
          <label htmlFor="login-password" className={comicLabelClass}>
            Password
          </label>
          <PasswordField
            id="login-password"
            value={password}
            onChange={setPassword}
            placeholder="Super Secret"
            autoComplete="current-password"
            disabled={isLoggingIn}
          />
        </div>

        <div className="flex items-center justify-between gap-3 pt-1 text-sm">
          <label className="inline-flex cursor-pointer items-center gap-2.5 font-semibold text-black">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              disabled={isLoggingIn}
              className="comic-checkbox h-6 w-6 rounded-full"
            />
            <span>Remember Me</span>
          </label>
          <Link
            href="/forgot-password"
            className="font-bold text-[#008fd6] underline decoration-2 underline-offset-2 hover:text-black"
          >
            Forgot Password?
          </Link>
        </div>

        <div className="pt-2">
          <button
            type="submit"
            disabled={isLoggingIn || !email || !password}
            aria-label="ZAP! Sign in"
            className="comic-action-btn inline-flex h-12 w-full -skew-x-[6deg] items-center justify-center gap-2 bg-[#00a6f4] px-6 text-white hover:bg-[#0097e0] disabled:cursor-not-allowed disabled:opacity-65 motion-reduce:transform-none"
          >
            {isLoggingIn && <Loader2 className="h-5 w-5 animate-spin text-white" aria-hidden="true" />}
            <span className="comic-button-text text-2xl uppercase">ZAP!</span>
          </button>
        </div>
      </form>

      <p className="mt-6 text-center text-sm font-semibold text-black">
        Not a member?{" "}
        <button
          type="button"
          onClick={onRegister}
          className="comic-display-font text-lg italic text-[#008fd6] underline decoration-2 underline-offset-2 hover:text-black focus:outline-none focus-visible:ring-2 focus-visible:ring-black"
        >
          JOIN THE UNIVERSE!
        </button>
      </p>
    </>
  );
}

function RegisterForm({ onLogin }: { onLogin: () => void }) {
  const { register, isRegistering } = useAuth();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [captchaInput, setCaptchaInput] = useState("");
  const { code, tick, refresh } = useCaptcha();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirm) {
      toast({
        title: "Passwords do not match",
        description: "Please make sure both password fields match.",
        variant: "destructive",
      });
      return;
    }
    if (password.length < 8) {
      toast({
        title: "Password too short",
        description: "Password must be at least 8 characters.",
        variant: "destructive",
      });
      return;
    }
    if (!agreed) {
      toast({
        title: "Terms required",
        description: "Please accept the Terms and Privacy Policy.",
        variant: "destructive",
      });
      return;
    }
    if (captchaInput.trim().toLowerCase() !== code.toLowerCase()) {
      toast({
        title: "Verification failed",
        description: "The code does not match.",
        variant: "destructive",
      });
      refresh();
      setCaptchaInput("");
      return;
    }
    try {
      await register({ email: email.trim().toLowerCase(), password, agreedToTerms: true });
      setLocation("/");
    } catch {
      refresh();
      setCaptchaInput("");
    }
  }

  return (
    <>
      <ComicBurstHeading title="JOIN THE UNIVERSE!" />

      <form className="space-y-3.5" onSubmit={submit}>
        <div>
          <label htmlFor="register-email" className={comicLabelClass}>
            Email Address
          </label>
          <input
            id="register-email"
            className={comicInputClass}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Your secret HQ email"
            autoComplete="email"
            required
            disabled={isRegistering}
          />
        </div>

        <div>
          <label htmlFor="register-password" className={comicLabelClass}>
            Create Password
          </label>
          <PasswordField
            id="register-password"
            value={password}
            onChange={setPassword}
            placeholder="At least 8 characters"
            autoComplete="new-password"
            disabled={isRegistering}
          />
        </div>

        <div>
          <label htmlFor="register-confirm" className={comicLabelClass}>
            Confirm Password
          </label>
          <PasswordField
            id="register-confirm"
            value={confirm}
            onChange={setConfirm}
            placeholder="Re-enter your password"
            autoComplete="new-password"
            disabled={isRegistering}
          />
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 pt-0.5 text-sm font-semibold text-black">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            required
            className="comic-checkbox h-5 w-5 shrink-0 rounded-full"
          />
          <span>
            I accept the{" "}
            <Link href="/terms" className="font-bold text-[#008fd6] underline decoration-2 underline-offset-2 hover:text-black">
              Terms
            </Link>{" "}
            &amp;{" "}
            <Link href="/privacy" className="font-bold text-[#008fd6] underline decoration-2 underline-offset-2 hover:text-black">
              Privacy Policy
            </Link>
          </span>
        </label>

        <CaptchaChallenge
          code={code}
          tick={tick}
          value={captchaInput}
          onChange={setCaptchaInput}
          onRefresh={() => {
            refresh();
            setCaptchaInput("");
          }}
          disabled={isRegistering}
          variant="comic"
        />

        <div className="pt-1.5">
          <button
            type="submit"
            disabled={isRegistering || !email || !password || !confirm || !agreed || !captchaInput}
            aria-label="POW! JOIN NOW"
            className="comic-action-btn inline-flex h-12 w-full -skew-x-[6deg] items-center justify-center gap-2 bg-[#e62429] px-6 text-white hover:bg-[#cf1e23] disabled:cursor-not-allowed disabled:opacity-65 motion-reduce:transform-none"
          >
            {isRegistering && <Loader2 className="h-5 w-5 animate-spin text-white" aria-hidden="true" />}
            <span className="comic-button-text text-2xl uppercase">POW! JOIN NOW</span>
          </button>
        </div>
      </form>

      <p className="mt-5 text-center text-sm font-semibold text-black">
        Already a hero?{" "}
        <button
          type="button"
          onClick={onLogin}
          className="comic-display-font text-lg italic text-[#008fd6] underline decoration-2 underline-offset-2 hover:text-black focus:outline-none focus-visible:ring-2 focus-visible:ring-black"
        >
          LOG IN!
        </button>
      </p>
    </>
  );
}

export default function AuthPage() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const search = useSearch();
  const [tab, setTab] = useState<"login" | "register">(() =>
    new URLSearchParams(window.location.search).get("mode") === "register"
      ? "register"
      : "login"
  );

  useEffect(() => {
    const mode = new URLSearchParams(search).get("mode");
    setTab(mode === "register" ? "register" : "login");
  }, [search]);

  if (user) return <Redirect to="/" />;

  const changeTab = (next: "login" | "register") => {
    setTab(next);
    setLocation(next === "register" ? "/auth?mode=register" : "/auth");
  };

  const isLogin = tab === "login";

  return (
    <main className="comic-auth-page flex min-h-screen flex-col items-center justify-center px-5 py-10 text-black">
      <div className="w-full max-w-[430px]">
        <div className="mb-4 flex justify-center">
          <Link
            href="/auth"
            aria-label="FoxyCards home"
            className="inline-block focus:outline-none focus-visible:ring-2 focus-visible:ring-black"
          >
            <FoxyCardsLogo size="lg" variant="dark" />
          </Link>
        </div>

        <div className="comic-card-stack">
          <div
            aria-hidden="true"
            className={`comic-card-backing transition-transform duration-200 motion-reduce:transform-none ${
              isLogin
                ? "translate-x-1 -translate-y-1 rotate-[2.2deg]"
                : "-translate-x-1 translate-y-1 -rotate-[2.2deg]"
            }`}
          />
          <section
            className={`comic-card-panel p-6 transition-transform duration-200 sm:p-8 motion-reduce:transform-none ${
              isLogin ? "sm:-rotate-[0.9deg]" : "sm:rotate-[0.7deg]"
            }`}
          >
            {isLogin ? (
              <LoginForm onRegister={() => changeTab("register")} />
            ) : (
              <RegisterForm onLogin={() => changeTab("login")} />
            )}
          </section>
        </div>

        <footer className="mt-8 flex items-center justify-center gap-3 text-xs font-extrabold text-black">
          <Link href="/privacy" className="underline decoration-2 underline-offset-2 hover:text-white">
            Privacy Policy
          </Link>
          <span aria-hidden="true">·</span>
          <Link href="/terms" className="underline decoration-2 underline-offset-2 hover:text-white">
            Terms of Service
          </Link>
        </footer>
      </div>
    </main>
  );
}
