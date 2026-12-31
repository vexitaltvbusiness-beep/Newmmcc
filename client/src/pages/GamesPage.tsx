import { useState, useCallback, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { GameRewardsBar, useCasinoChips, useGameTokens } from "@/components/GameRewardsBar";

interface PlayingCard {
  suit: "♥" | "♦" | "♠" | "♣";
  value: number;
  display: string;
  color: string;
}

type GameState = "betting" | "guessing" | "result";
type MessageType = "normal" | "win" | "lose" | "tie";

const SUITS: Array<"♥" | "♦" | "♠" | "♣"> = ["♥", "♦", "♠", "♣"];
const VALUES = [
  { val: 2, display: "2" },
  { val: 3, display: "3" },
  { val: 4, display: "4" },
  { val: 5, display: "5" },
  { val: 6, display: "6" },
  { val: 7, display: "7" },
  { val: 8, display: "8" },
  { val: 9, display: "9" },
  { val: 10, display: "10" },
  { val: 11, display: "J" },
  { val: 12, display: "Q" },
  { val: 13, display: "K" },
  { val: 14, display: "A" },
];

function createShuffledDeck(): PlayingCard[] {
  const newDeck: PlayingCard[] = [];
  for (const suit of SUITS) {
    for (const value of VALUES) {
      newDeck.push({
        suit,
        value: value.val,
        display: value.display,
        color: suit === "♥" || suit === "♦" ? "text-red-600" : "text-slate-900",
      });
    }
  }
  for (let i = newDeck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newDeck[i], newDeck[j]] = [newDeck[j], newDeck[i]];
  }
  return newDeck;
}

export default function GamesPage() {
  const [location] = useLocation();
  const { tokens: rewardTokens } = useGameTokens(0);
  const { chips: balance, setChips: setBalance } = useCasinoChips(1000);
  const [wagerInput, setWagerInput] = useState<string>("10");
  const [currentWager, setCurrentWager] = useState<number>(10);
  const [deck, setDeck] = useState<PlayingCard[]>(() => createShuffledDeck());
  const [card1, setCard1] = useState<PlayingCard | null>(null);
  const [card2, setCard2] = useState<PlayingCard | null>(null);
  const [gameState, setGameState] = useState<GameState>("betting");
  const [message, setMessage] = useState<{ text: string; type: MessageType }>({
    text: "Place your wager to begin!",
    type: "normal",
  });

  const drawFromDeck = useCallback(
    (currentDeck: PlayingCard[]): { drawn: PlayingCard; remaining: PlayingCard[] } => {
      const workingDeck = currentDeck.length === 0 ? createShuffledDeck() : [...currentDeck];
      const drawn = workingDeck.pop()!;
      return { drawn, remaining: workingDeck };
    },
    [],
  );

  const handleDeal = () => {
    const rawWager = parseInt(wagerInput, 10);
    if (Number.isNaN(rawWager) || rawWager <= 0) {
      setMessage({ text: "Please enter a valid wager.", type: "lose" });
      return;
    }
    if (rawWager > balance) {
      setMessage({ text: "You don't have enough tokens!", type: "lose" });
      setWagerInput(String(balance));
      return;
    }

    const { drawn, remaining } = drawFromDeck(deck);
    setDeck(remaining);
    setCurrentWager(rawWager);
    setBalance((prev) => prev - rawWager);
    setCard1(drawn);
    setCard2(null);
    setGameState("guessing");
    setMessage({
      text: `Wager: ${rawWager} tokens. Higher or Lower?`,
      type: "normal",
    });
  };

  const handleGuess = (guess: "higher" | "lower") => {
    if (!card1) return;
    const { drawn, remaining } = drawFromDeck(deck);
    setDeck(remaining);
    setCard2(drawn);
    setGameState("result");

    if (drawn.value === card1.value) {
      setBalance((prev) => prev + currentWager);
      setMessage({ text: "Tie! Tokens refunded.", type: "tie" });
    } else if (
      (guess === "higher" && drawn.value > card1.value) ||
      (guess === "lower" && drawn.value < card1.value)
    ) {
      const winnings = currentWager * 2;
      setBalance((prev) => prev + winnings);
      setMessage({ text: `You Win! +${winnings} tokens!`, type: "win" });
    } else {
      setMessage({ text: "You Lose!", type: "lose" });
    }
  };

  const handlePlayAgain = () => {
    setCard1(null);
    setCard2(null);
    setGameState("betting");
    setMessage({ text: "Place your wager for the next round!", type: "normal" });
    const parsed = parseInt(wagerInput, 10);
    if (parsed > balance) {
      setWagerInput(String(balance > 0 ? balance : 10));
    }
  };

  const handleBankruptRescue = () => {
    setBalance(1000);
    setWagerInput("10");
    setMessage({ text: "Practice chips reloaded! +1,000 table chips.", type: "win" });
  };

  const messageClassName =
    message.type === "win"
      ? "font-display text-xl sm:text-2xl font-bold text-[#15803d]"
      : message.type === "lose"
        ? "font-display text-xl sm:text-2xl font-bold text-[#f05d30]"
        : message.type === "tie"
          ? "font-display text-xl sm:text-2xl font-bold text-[#177db8]"
          : "font-display text-base sm:text-lg font-bold text-[#232931]";

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <style>{`
        .card-enter {
          animation: hiLowSlideIn 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
          opacity: 0;
          transform: translateY(-20px) scale(0.9);
        }
        @keyframes hiLowSlideIn {
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
      `}</style>

      <GameRewardsBar
        activeGame={location === "/games/rewards" ? "rewards" : "hi-or-low"}
        tokens={rewardTokens}
        defaultExpanded={true}
      />

      <div className="gui-panel mx-auto max-w-lg w-full overflow-hidden">
        {/* Header */}
        <div className="flex flex-col items-center gap-3 border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-6 py-5 text-center">
          <h1 className="font-display text-3xl font-bold text-[#232931] leading-tight">
            FoxyCards{" "}
            <span className="text-xl font-bold text-[#5c3d00]">Hi or Low</span>
          </h1>
          <div className="gui-counter-blue px-4 py-1.5 text-base">
            <span>🪙 Practice Chips:</span>
            <span
              id="balance-display"
              data-testid="text-token-balance"
              className="ml-1.5 font-mono font-bold tracking-wider"
            >
              {balance}
            </span>
          </div>
        </div>

        {/* Game Area */}
        <div className="p-6 space-y-5">
          {/* Cards Display */}
          <div className="gui-panel-cream flex justify-center gap-4 p-5" id="cards-container">
            {card1 ? (
              <div
                key={`card1-${card1.suit}-${card1.display}`}
                className="card-enter w-32 h-48 bg-white border-[2.5px] border-[#232931] rounded-xl shadow-[0_4px_0_#232931] flex flex-col justify-between p-2.5 select-none"
                data-testid="card-slot-1"
              >
                <div className={`${card1.color} text-lg font-bold leading-none`}>
                  {card1.display}
                  <br />
                  {card1.suit}
                </div>
                <div className={`${card1.color} text-5xl flex justify-center items-center h-full`}>
                  {card1.suit}
                </div>
                <div className={`${card1.color} text-lg font-bold leading-none text-right rotate-180`}>
                  {card1.display}
                  <br />
                  {card1.suit}
                </div>
              </div>
            ) : (
              <div
                className="w-32 h-48 border-[2.5px] border-dashed border-[#232931]/30 bg-white/70 rounded-xl flex items-center justify-center font-display text-sm font-bold text-[#5c6672]"
                data-testid="card-slot-1-empty"
              >
                Card 1
              </div>
            )}

            {card2 ? (
              <div
                key={`card2-${card2.suit}-${card2.display}`}
                className="card-enter w-32 h-48 bg-white border-[2.5px] border-[#232931] rounded-xl shadow-[0_4px_0_#232931] flex flex-col justify-between p-2.5 select-none"
                style={{ animationDelay: "100ms" }}
                data-testid="card-slot-2"
              >
                <div className={`${card2.color} text-lg font-bold leading-none`}>
                  {card2.display}
                  <br />
                  {card2.suit}
                </div>
                <div className={`${card2.color} text-5xl flex justify-center items-center h-full`}>
                  {card2.suit}
                </div>
                <div className={`${card2.color} text-lg font-bold leading-none text-right rotate-180`}>
                  {card2.display}
                  <br />
                  {card2.suit}
                </div>
              </div>
            ) : (
              <div
                className="w-32 h-48 border-[2.5px] border-dashed border-[#232931]/30 bg-white/70 rounded-xl flex items-center justify-center font-display text-sm font-bold text-[#5c6672]"
                data-testid="card-slot-2-empty"
              >
                Card 2
              </div>
            )}
          </div>

          {/* Messages */}
          <div
            id="message-container"
            className="text-center min-h-12 flex items-center justify-center transition-all duration-300"
          >
            <p id="game-message" data-testid="text-game-message" className={messageClassName}>
              {message.text}
            </p>
          </div>

          {/* Controls: Betting Phase */}
          {gameState === "betting" && (
            <div id="betting-controls" className="space-y-4">
              <div className="flex flex-col gap-2">
                <label
                  htmlFor="wager-input"
                  className="font-display text-xs text-[#5c6672] font-bold uppercase tracking-wider text-center"
                >
                  Your Wager
                </label>
                <div className="flex gap-2.5 justify-center">
                  <input
                    type="number"
                    id="wager-input"
                    data-testid="input-wager"
                    value={wagerInput}
                    min={1}
                    onChange={(e) => setWagerInput(e.target.value)}
                    className="gui-input w-28 h-11 text-center text-xl font-bold"
                  />
                  <button
                    id="btn-deal"
                    type="button"
                    data-testid="btn-deal"
                    disabled={balance <= 0}
                    onClick={handleDeal}
                    className="gui-btn gui-btn-orange h-11 px-7 text-base"
                  >
                    Deal
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Controls: Guessing Phase */}
          {gameState === "guessing" && (
            <div id="guessing-controls" className="flex flex-col gap-3">
              <p className="text-center text-sm font-bold text-[#5c6672]">
                Will the next card be higher or lower?
              </p>
              <div className="flex gap-3 justify-center">
                <button
                  id="btn-higher"
                  type="button"
                  data-testid="btn-higher"
                  onClick={() => handleGuess("higher")}
                  className="gui-btn gui-btn-blue flex-1 h-12 text-base"
                >
                  ⬆ Higher
                </button>
                <button
                  id="btn-lower"
                  type="button"
                  data-testid="btn-lower"
                  onClick={() => handleGuess("lower")}
                  className="gui-btn gui-btn-orange flex-1 h-12 text-base"
                >
                  ⬇ Lower
                </button>
              </div>
            </div>
          )}

          {/* Controls: Result Phase */}
          {gameState === "result" && (
            <div id="result-controls" className="flex justify-center pt-1">
              <button
                id="btn-play-again"
                type="button"
                data-testid="btn-play-again"
                onClick={handlePlayAgain}
                className="gui-btn gui-btn-yellow h-11 px-8 text-base"
              >
                Play Again
              </button>
            </div>
          )}

          {/* Reload Practice Chips Prompt when Out of Chips */}
          {gameState === "betting" && balance <= 0 && (
            <div
              id="bankrupt-container"
              className="gui-panel-cream flex flex-col items-center gap-3 p-4 text-center"
            >
              <p className="text-xs text-[#232931] font-bold">
                Out of table practice chips! Reload free practice chips to keep playing, or earn redeemable reward points above:
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={handleBankruptRescue}
                  data-testid="btn-reload-chips"
                  className="gui-btn gui-btn-orange h-9 px-4 text-xs"
                >
                  🪙 Reload 1,000 Chips
                </button>
                <Link
                  href="/games/rewards#buy-tokens"
                  data-testid="btn-bankrupt-buy-tokens"
                  className="gui-btn gui-btn-yellow h-9 px-4 text-xs"
                >
                  🎟️ Buy Reward Points
                </Link>
                <Link
                  href="/cards"
                  data-testid="btn-bankrupt-buy-cards"
                  className="gui-btn gui-btn-blue h-9 px-4 text-xs"
                >
                  💳 Buy Cards (+1,000 Pts)
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
