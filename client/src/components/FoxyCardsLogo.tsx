interface FoxyCardsLogoProps {
  size?: "sm" | "md" | "lg";
  variant?: "light" | "dark";
  className?: string;
}

export function FoxyCardsLogo({
  size = "md",
  variant = "light",
  className = "",
}: FoxyCardsLogoProps) {
  const iconSizes = {
    sm: "h-8 w-8",
    md: "h-9 w-9",
    lg: "h-16 w-16 sm:h-20 sm:w-20",
  }[size];

  const textSizes = {
    sm: "text-lg",
    md: "text-xl sm:text-2xl",
    lg: "text-3xl sm:text-4xl",
  }[size];

  const cardsColor = variant === "dark" ? "text-[#ffdc66]" : "text-[#2ca6ea]";
  const outlineShadow =
    variant === "dark"
      ? "[text-shadow:0_2px_0_#232931,1px_1px_0_#232931,-1px_-1px_0_#232931]"
      : "[text-shadow:0_2px_0_#232931]";

  return (
    <span className={`inline-flex items-center gap-2 select-none ${className}`}>
      <img
        src="/assets/foxycards-icon.jpg"
        alt="FoxyCards"
        referrerPolicy="no-referrer"
        className={`${iconSizes} shrink-0 rounded-full border-2 border-[#232931] bg-white object-cover shadow-[0_2px_0_#232931]`}
      />
      <span
        className={`font-display font-extrabold tracking-tight leading-none ${textSizes} ${outlineShadow}`}
      >
        <span className="text-[#f05d30]">Foxy</span>
        <span className={cardsColor}>Cards</span>
      </span>
    </span>
  );
}
