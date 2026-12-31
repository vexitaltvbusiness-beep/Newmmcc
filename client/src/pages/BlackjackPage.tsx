import { useState, useCallback, useEffect, useRef } from "react";
import { Link } from "wouter";
import { GameRewardsBar, useCasinoChips, useGameTokens } from "@/components/GameRewardsBar";

interface BlackjackCard {
  suit: "♥" | "♦" | "♠" | "♣";
  value: string;
  color: string;
}

type BlackjackGameState = "betting" | "playing" | "dealerTurn" | "gameOver";
type MessageType = "normal" | "win" | "lose" | "tie";

const SUITS: Array<"♥" | "♦" | "♠" | "♣"> = ["♥", "♦", "♠", "♣"];
const VALUES = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];

function createShoe(): BlackjackCard[] {
  const newDeck: BlackjackCard[] = [];
  for (let i = 0; i < 4; i++) {
    for (const suit of SUITS) {
      for (const value of VALUES) {
        newDeck.push({
          suit,
          value,
          color: suit === "♥" || suit === "♦" ? "text-red-600" : "text-slate-900",
        });
      }
    }
  }
  for (let i = newDeck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newDeck[i], newDeck[j]] = [newDeck[j], newDeck[i]];
  }
  return newDeck;
}

function calculateScore(hand: BlackjackCard[]): number {
  let score = 0;
  let aces = 0;

  for (const card of hand) {
    if (card.value === "A") {
      score += 11;
      aces += 1;
    } else if (["J", "Q", "K"].includes(card.value)) {
      score += 10;
    } else {
      score += parseInt(card.value, 10);
    }
  }

  while (score > 21 && aces > 0) {
    score -= 10;
    aces -= 1;
  }

  return score;
}

function isBlackjack(hand: BlackjackCard[]): boolean {
  return hand.length === 2 && calculateScore(hand) === 21;
}

export default function BlackjackPage() {
  const { tokens: rewardTokens } = useGameTokens(0);
  const { chips: balance, setChips: setBalance } = useCasinoChips(1000);
  const [betInput, setBetInput] = useState<string>("10");
  const [currentBet, setCurrentBet] = useState<number>(0);
  const [playerHand, setPlayerHand] = useState<BlackjackCard[]>([]);
  const [dealerHand, setDealerHand] = useState<BlackjackCard[]>([]);
  const [gameState, setGameState] = useState<BlackjackGameState>("betting");
  const [dealerHidden, setDealerHidden] = useState<boolean>(true);
  const [message, setMessage] = useState<{ text: string; type: MessageType }>({
    text: "Place your bet to start the game!",
    type: "normal",
  });
  const [payoutInfo, setPayoutInfo] = useState<{ text: string; className: string } | null>(null);

  const deckRef = useRef<BlackjackCard[]>(createShoe());
  const timersRef = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  const drawCard = useCallback((): BlackjackCard => {
    if (deckRef.current.length < 10) {
      deckRef.current = createShoe();
    }
    return deckRef.current.pop()!;
  }, []);

  const endGame = useCallback(
    (
      pHand: BlackjackCard[],
      dHand: BlackjackCard[],
      bet: number,
      playerHasBJ = false,
      dealerHasBJ = false,
      playerBusted = false,
    ) => {
      setDealerHidden(false);
      setGameState("gameOver");

      const pScore = calculateScore(pHand);
      const dScore = calculateScore(dHand);

      if (playerBusted) {
        setMessage({ text: "Bust! You lose.", type: "lose" });
        setPayoutInfo({
          text: `-${bet} Tokens`,
          className: "text-sm font-extrabold text-[#f05d30] mt-1",
        });
      } else if (playerHasBJ && dealerHasBJ) {
        setMessage({ text: "Push! Both have Blackjack.", type: "tie" });
        setBalance((prev) => prev + bet);
        setPayoutInfo({
          text: "0 Tokens (Refunded)",
          className: "text-sm font-extrabold text-[#177db8] mt-1",
        });
      } else if (playerHasBJ) {
        const profit = Math.floor(bet * 1.5);
        const totalReturn = bet + profit;
        setMessage({ text: "Blackjack! You win!", type: "win" });
        setBalance((prev) => prev + totalReturn);
        setPayoutInfo({
          text: `+${profit} Tokens (3:2 Blackjack!)`,
          className: "text-sm font-extrabold text-[#15803d] mt-1",
        });
      } else if (dealerHasBJ) {
        setMessage({ text: "Dealer has Blackjack! You lose.", type: "lose" });
        setPayoutInfo({
          text: `-${bet} Tokens`,
          className: "text-sm font-extrabold text-[#f05d30] mt-1",
        });
      } else if (dScore > 21) {
        setMessage({ text: "Dealer busts! You win!", type: "win" });
        setBalance((prev) => prev + bet * 2);
        setPayoutInfo({
          text: `+${bet} Tokens`,
          className: "text-sm font-extrabold text-[#15803d] mt-1",
        });
      } else if (pScore > dScore) {
        setMessage({ text: "You win!", type: "win" });
        setBalance((prev) => prev + bet * 2);
        setPayoutInfo({
          text: `+${bet} Tokens`,
          className: "text-sm font-extrabold text-[#15803d] mt-1",
        });
      } else if (dScore > pScore) {
        setMessage({ text: "Dealer wins!", type: "lose" });
        setPayoutInfo({
          text: `-${bet} Tokens`,
          className: "text-sm font-extrabold text-[#f05d30] mt-1",
        });
      } else {
        setMessage({ text: "Push! It's a tie.", type: "tie" });
        setBalance((prev) => prev + bet);
        setPayoutInfo({
          text: "0 Tokens (Refunded)",
          className: "text-sm font-extrabold text-[#177db8] mt-1",
        });
      }
    },
    [],
  );

  const handleDeal = () => {
    clearTimers();
    const rawBet = parseInt(betInput, 10);
    if (Number.isNaN(rawBet) || rawBet <= 0) {
      setMessage({ text: "Please enter a valid bet.", type: "lose" });
      return;
    }
    if (rawBet > balance) {
      setMessage({ text: "Not enough tokens!", type: "lose" });
      setBetInput(String(balance));
      return;
    }

    const pHand = [drawCard(), drawCard()];
    const dHand = [drawCard(), drawCard()];

    setCurrentBet(rawBet);
    setBalance((prev) => prev - rawBet);
    setPlayerHand(pHand);
    setDealerHand(dHand);
    setDealerHidden(true);
    setGameState("playing");
    setMessage({ text: "Good luck!", type: "normal" });
    setPayoutInfo(null);

    const pBJ = isBlackjack(pHand);
    const dBJ = isBlackjack(dHand);

    if (pBJ || dBJ) {
      const t = window.setTimeout(() => {
        endGame(pHand, dHand, rawBet, pBJ, dBJ, false);
      }, 800);
      timersRef.current.push(t);
    }
  };

  const handleHit = () => {
    if (gameState !== "playing") return;
    const nextHand = [...playerHand, drawCard()];
    setPlayerHand(nextHand);

    const score = calculateScore(nextHand);
    if (score > 21) {
      const t = window.setTimeout(() => {
        endGame(nextHand, dealerHand, currentBet, false, false, true);
      }, 500);
      timersRef.current.push(t);
    }
  };

  const runDealerTurn = useCallback(
    (currentDealerHand: BlackjackCard[], pHand: BlackjackCard[], bet: number) => {
      const dScore = calculateScore(currentDealerHand);
      if (dScore < 17) {
        const nextDealerHand = [...currentDealerHand, drawCard()];
        setDealerHand(nextDealerHand);
        const t = window.setTimeout(() => {
          runDealerTurn(nextDealerHand, pHand, bet);
        }, 800);
        timersRef.current.push(t);
      } else {
        endGame(pHand, currentDealerHand, bet, false, false, false);
      }
    },
    [drawCard, endGame],
  );

  const handleStand = () => {
    if (gameState !== "playing") return;
    setGameState("dealerTurn");
    setDealerHidden(false);

    const t = window.setTimeout(() => {
      runDealerTurn(dealerHand, playerHand, currentBet);
    }, 800);
    timersRef.current.push(t);
  };

  const handlePlayAgain = () => {
    clearTimers();
    setPlayerHand([]);
    setDealerHand([]);
    setDealerHidden(true);
    setGameState("betting");
    setPayoutInfo(null);
    setMessage({ text: "Place your bet for the next hand!", type: "normal" });
    const parsed = parseInt(betInput, 10);
    if (parsed > balance) {
      setBetInput(String(balance > 0 ? balance : 10));
    }
  };

  const handleBankruptRescue = () => {
    setBalance(1000);
    setBetInput("10");
    setMessage({ text: "Practice chips reloaded! +1,000 table chips.", type: "win" });
  };

  const messageClassName =
    message.type === "win"
      ? "font-display text-xl font-bold text-[#15803d]"
      : message.type === "lose"
        ? "font-display text-xl font-bold text-[#f05d30]"
        : message.type === "tie"
          ? "font-display text-xl font-bold text-[#177db8]"
          : "font-display text-lg font-bold text-[#232931]";

  const playerScore = playerHand.length > 0 ? calculateScore(playerHand) : null;
  const dealerScoreText =
    dealerHand.length > 0
      ? dealerHidden
        ? `${calculateScore([dealerHand[0]])} + ?`
        : String(calculateScore(dealerHand))
      : null;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <style>{`
        .card-enter {
          animation: bjSlideIn 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
          opacity: 0;
          transform: translateY(-20px) scale(0.9);
        }
        @keyframes bjSlideIn {
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
        .playing-card {
          width: 5rem;
          height: 7.5rem;
          flex-shrink: 0;
        }
        @media (min-width: 640px) {
          .playing-card {
            width: 6rem;
            height: 9rem;
          }
        }
      `}</style>

      <GameRewardsBar
        activeGame="blackjack"
        tokens={rewardTokens}
        defaultExpanded={true}
      />

      <div className="gui-panel mx-auto max-w-2xl w-full overflow-hidden">
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-center gap-4 border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-6 py-5 text-center sm:text-left">
          <h1 className="font-display text-3xl text-[#232931] font-bold leading-tight">
            FoxyCards{" "}
            <span className="text-xl text-[#5c3d00] font-bold tracking-wide">
              Blackjack
            </span>
          </h1>
          <div className="gui-counter-blue px-4 py-2 text-base">
            <span>🪙 Practice Chips:</span>
            <span
              id="balance-display"
              data-testid="text-blackjack-balance"
              className="ml-1.5 font-mono font-bold text-xl tracking-wider"
            >
              {balance}
            </span>
          </div>
        </div>

        {/* Game Area */}
        <div className="p-5 sm:p-7 flex flex-col gap-5">
          {/* Dealer Area */}
          <div className="gui-panel-cream flex flex-col items-center p-4 min-h-[168px]">
            <div className="flex justify-between w-full max-w-sm mb-2.5 px-1">
              <span className="font-display text-[#5c6672] font-bold uppercase tracking-wider text-xs">
                Dealer
              </span>
              {dealerScoreText !== null && (
                <span
                  id="dealer-score"
                  data-testid="text-dealer-score"
                  className="gui-counter-blue text-xs px-2.5 py-0.5"
                >
                  {dealerScoreText}
                </span>
              )}
            </div>
            <div id="dealer-cards" className="flex justify-center gap-2.5 flex-wrap">
              {dealerHand.length === 0 ? (
                <div className="playing-card border-[2.5px] border-dashed border-[#232931]/25 bg-white/70 rounded-xl flex items-center justify-center font-display text-xs font-bold text-[#5c6672]">
                  Dealer
                </div>
              ) : (
                dealerHand.map((card, index) => {
                  const isHidden = dealerHidden && index === 1;
                  if (isHidden) {
                    return (
                      <div
                        key={`dealer-hidden-${index}`}
                        className="card-enter playing-card gui-panel-blue rounded-xl flex items-center justify-center relative overflow-hidden"
                        style={{ animationDelay: `${index * 100}ms` }}
                        data-testid="dealer-card-hidden"
                      >
                        <div className="absolute inset-1.5 border-2 border-white/40 rounded-lg opacity-45 bg-[repeating-linear-gradient(45deg,transparent,transparent_8px,rgba(255,255,255,0.22)_8px,rgba(255,255,255,0.22)_16px)]" />
                        <div className="font-display font-bold text-white text-2xl drop-shadow-[0_2px_0_#232931]">FC</div>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={`dealer-${index}-${card.suit}-${card.value}`}
                      className="card-enter playing-card bg-white border-[2.5px] border-[#232931] rounded-xl shadow-[0_4px_0_#232931] flex flex-col justify-between p-2 select-none"
                      style={{ animationDelay: `${index * 100}ms` }}
                      data-testid={`dealer-card-${index}`}
                    >
                      <div className={`${card.color} text-sm sm:text-lg font-bold leading-none`}>
                        {card.value}
                        <br />
                        <span className="text-xs sm:text-base">{card.suit}</span>
                      </div>
                      <div
                        className={`${card.color} text-3xl sm:text-5xl flex justify-center items-center h-full`}
                      >
                        {card.suit}
                      </div>
                      <div
                        className={`${card.color} text-sm sm:text-lg font-bold leading-none text-right rotate-180`}
                      >
                        {card.value}
                        <br />
                        <span className="text-xs sm:text-base">{card.suit}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Messages */}
          <div
            id="message-container"
            className="text-center min-h-14 flex flex-col items-center justify-center"
          >
            <p id="game-message" data-testid="text-blackjack-message" className={messageClassName}>
              {message.text}
            </p>
            {gameState === "gameOver" && payoutInfo && (
              <p
                id="payout-message"
                data-testid="text-payout-message"
                className={payoutInfo.className}
              >
                {payoutInfo.text}
              </p>
            )}
          </div>

          {/* Player Area */}
          <div className="gui-panel-cream flex flex-col items-center p-4 min-h-[168px]">
            <div className="flex justify-between w-full max-w-sm mb-2.5 px-1">
              <span className="font-display text-[#5c6672] font-bold uppercase tracking-wider text-xs">
                Player
              </span>
              {playerScore !== null && (
                <span
                  id="player-score"
                  data-testid="text-player-score"
                  className="gui-counter-blue text-xs px-2.5 py-0.5"
                >
                  {playerScore}
                </span>
              )}
            </div>
            <div id="player-cards" className="flex justify-center gap-2.5 flex-wrap">
              {playerHand.length === 0 ? (
                <div className="playing-card border-[2.5px] border-dashed border-[#232931]/25 bg-white/70 rounded-xl flex items-center justify-center font-display text-xs font-bold text-[#5c6672]">
                  Player
                </div>
              ) : (
                playerHand.map((card, index) => (
                  <div
                    key={`player-${index}-${card.suit}-${card.value}`}
                    className="card-enter playing-card bg-white border-[2.5px] border-[#232931] rounded-xl shadow-[0_4px_0_#232931] flex flex-col justify-between p-2 select-none"
                    style={{ animationDelay: `${index * 100}ms` }}
                    data-testid={`player-card-${index}`}
                  >
                    <div className={`${card.color} text-sm sm:text-lg font-bold leading-none`}>
                      {card.value}
                      <br />
                      <span className="text-xs sm:text-base">{card.suit}</span>
                    </div>
                    <div
                      className={`${card.color} text-3xl sm:text-5xl flex justify-center items-center h-full`}
                    >
                      {card.suit}
                    </div>
                    <div
                      className={`${card.color} text-sm sm:text-lg font-bold leading-none text-right rotate-180`}
                    >
                      {card.value}
                      <br />
                      <span className="text-xs sm:text-base">{card.suit}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Controls */}
          <div className="border-t-2 border-dashed border-[#cbd5e1] pt-5">
            {/* Betting Phase */}
            {gameState === "betting" && (
              <div id="betting-controls" className="flex flex-col items-center gap-4">
                <div className="flex items-center gap-2.5">
                  <button
                    id="btn-bet-min"
                    type="button"
                    data-testid="btn-bet-min"
                    onClick={() => setBetInput("1")}
                    className="gui-btn gui-btn-white h-10 px-4 text-xs"
                  >
                    Min
                  </button>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#f05d30] font-extrabold">
                      $
                    </span>
                    <input
                      type="number"
                      id="bet-input"
                      data-testid="input-blackjack-bet"
                      value={betInput}
                      min={1}
                      onChange={(e) => setBetInput(e.target.value)}
                      className="gui-input h-11 w-32 pl-7 pr-3 text-xl font-bold text-center"
                    />
                  </div>
                  <button
                    id="btn-bet-max"
                    type="button"
                    data-testid="btn-bet-max"
                    onClick={() => setBetInput(String(balance > 0 ? balance : 1))}
                    className="gui-btn gui-btn-white h-10 px-4 text-xs"
                  >
                    Max
                  </button>
                </div>
                <button
                  id="btn-deal"
                  type="button"
                  data-testid="btn-blackjack-deal"
                  disabled={balance <= 0}
                  onClick={handleDeal}
                  className="gui-btn gui-btn-orange w-full max-w-xs h-12 text-base uppercase tracking-wide"
                >
                  Deal Cards
                </button>
              </div>
            )}

            {/* Action Phase (Hit/Stand) */}
            {gameState === "playing" && (
              <div id="action-controls" className="flex justify-center gap-4">
                <button
                  id="btn-hit"
                  type="button"
                  data-testid="btn-blackjack-hit"
                  onClick={handleHit}
                  className="gui-btn gui-btn-blue flex-1 max-w-[160px] h-12 text-base uppercase tracking-wide"
                >
                  Hit
                </button>
                <button
                  id="btn-stand"
                  type="button"
                  data-testid="btn-blackjack-stand"
                  onClick={handleStand}
                  className="gui-btn gui-btn-orange flex-1 max-w-[160px] h-12 text-base uppercase tracking-wide"
                >
                  Stand
                </button>
              </div>
            )}

            {/* Result Phase */}
            {gameState === "gameOver" && (
              <div id="result-controls" className="flex justify-center">
                <button
                  id="btn-play-again"
                  type="button"
                  data-testid="btn-blackjack-play-again"
                  onClick={handlePlayAgain}
                  className="gui-btn gui-btn-yellow w-full max-w-xs h-12 text-base uppercase tracking-wide"
                >
                  Play Again
                </button>
              </div>
            )}

            {/* Reload Practice Chips Prompt when Out of Chips */}
            {gameState === "betting" && balance <= 0 && (
              <div
                id="bankrupt-controls"
                className="gui-panel-cream flex flex-col items-center gap-2.5 mt-4 p-4 text-center"
              >
                <p className="text-xs text-[#232931] font-bold">
                  Out of table practice chips! Reload free practice chips to keep playing, or collect redeemable reward points above:
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleBankruptRescue}
                    data-testid="btn-blackjack-reload-chips"
                    className="gui-btn gui-btn-orange h-9 px-4 text-xs"
                  >
                    🪙 Reload 1,000 Chips
                  </button>
                  <Link
                    href="/games/rewards#buy-tokens"
                    data-testid="btn-blackjack-buy-tokens"
                    className="gui-btn gui-btn-yellow h-9 px-4 text-xs"
                  >
                    🎟️ Buy Reward Points
                  </Link>
                  <Link
                    href="/cards"
                    data-testid="btn-blackjack-buy-cards"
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
    </div>
  );
}
