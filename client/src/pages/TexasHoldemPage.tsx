import { useState, useCallback, useEffect, useRef } from "react";
import { Link } from "wouter";
import { GameRewardsBar, useCasinoChips, useGameTokens } from "@/components/GameRewardsBar";

type Suit = "♠" | "♥" | "♦" | "♣";

interface PokerCard {
  suit: Suit;
  rank: number; // 2..14 (11=J, 12=Q, 13=K, 14=A)
  name: string;
}

interface HandEvaluation {
  category: number;
  name: string;
  score: number;
  cards: PokerCard[];
  groups: Array<{ rank: number; count: number }>;
}

type Phase = "preflop" | "flop" | "turn" | "river" | "showdown";

const SUITS: Suit[] = ["♠", "♥", "♦", "♣"];
const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const RANK_NAMES: Record<number, string> = { 11: "J", 12: "Q", 13: "K", 14: "A" };
const SUIT_COLORS: Record<Suit, string> = {
  "♠": "text-slate-800",
  "♣": "text-slate-800",
  "♥": "text-red-600",
  "♦": "text-red-600",
};

const BLIND = 20;

function createShuffledDeck(): PokerCard[] {
  const cards: PokerCard[] = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      cards.push({ suit: s, rank: r, name: RANK_NAMES[r] || r.toString() });
    }
  }
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function getCombinations<T>(arr: T[], k: number): T[][] {
  const ret: T[][] = [];
  for (let i = 0; i < arr.length; i++) {
    if (k === 1) {
      ret.push([arr[i]]);
    } else {
      const sub = getCombinations(arr.slice(i + 1, arr.length), k - 1);
      for (let subI = 0; subI < sub.length; subI++) {
        const next = sub[subI];
        next.unshift(arr[i]);
        ret.push(next);
      }
    }
  }
  return ret;
}

function evaluate5Cards(inputCards: PokerCard[]): HandEvaluation {
  const cards = [...inputCards].sort((a, b) => b.rank - a.rank);
  const isFlush = cards.every((c) => c.suit === cards[0].suit);

  let isStraight = false;
  let straightHigh = 0;
  if (
    cards[0].rank === 14 &&
    cards[1].rank === 5 &&
    cards[2].rank === 4 &&
    cards[3].rank === 3 &&
    cards[4].rank === 2
  ) {
    isStraight = true;
    straightHigh = 5;
  } else {
    isStraight = true;
    for (let i = 1; i < 5; i++) {
      if (cards[i - 1].rank - cards[i].rank !== 1) {
        isStraight = false;
        break;
      }
    }
    if (isStraight) straightHigh = cards[0].rank;
  }

  const counts: Record<number, number> = {};
  cards.forEach((c) => {
    counts[c.rank] = (counts[c.rank] || 0) + 1;
  });
  const groups = Object.keys(counts).map((r) => ({
    rank: parseInt(r, 10),
    count: counts[parseInt(r, 10)],
  }));
  groups.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    return b.rank - a.rank;
  });

  let rankCategory = 0;
  let name = "";
  let score = 0;

  if (isStraight && isFlush && straightHigh === 14) {
    rankCategory = 9;
    name = "Royal Flush";
  } else if (isStraight && isFlush) {
    rankCategory = 8;
    name = "Straight Flush";
  } else if (groups[0].count === 4) {
    rankCategory = 7;
    name = "Four of a Kind";
  } else if (groups[0].count === 3 && groups[1].count === 2) {
    rankCategory = 6;
    name = "Full House";
  } else if (isFlush) {
    rankCategory = 5;
    name = "Flush";
  } else if (isStraight) {
    rankCategory = 4;
    name = "Straight";
  } else if (groups[0].count === 3) {
    rankCategory = 3;
    name = "Three of a Kind";
  } else if (groups[0].count === 2 && groups[1].count === 2) {
    rankCategory = 2;
    name = "Two Pair";
  } else if (groups[0].count === 2) {
    rankCategory = 1;
    name = "Pair";
  } else {
    rankCategory = 0;
    name = "High Card";
  }

  score += rankCategory * 10000000000;

  let multiplier = 100000000;
  for (const g of groups) {
    score += g.rank * multiplier;
    multiplier /= 100;
  }

  if (isStraight && straightHigh === 5) {
    score = rankCategory * 10000000000 + 5 * 100000000;
  } else if (isFlush || rankCategory === 0) {
    score =
      rankCategory * 10000000000 +
      cards[0].rank * 100000000 +
      cards[1].rank * 1000000 +
      cards[2].rank * 10000 +
      cards[3].rank * 100 +
      cards[4].rank;
  }

  return { category: rankCategory, name, score, cards, groups };
}

function evaluate7Cards(holeCards: PokerCard[], commCards: PokerCard[]): HandEvaluation | null {
  const allCards = [...holeCards, ...commCards];
  if (allCards.length < 5) return null;
  const combos = getCombinations(allCards, 5);
  let bestHand: HandEvaluation | null = null;

  for (const combo of combos) {
    const evalHand = evaluate5Cards([...combo]);
    if (!bestHand || evalHand.score > bestHand.score) {
      bestHand = evalHand;
    }
  }
  return bestHand;
}

function describePreflopHand(holeCards: PokerCard[]): string {
  if (holeCards.length < 2) return "-";
  const [c1, c2] = [...holeCards].sort((a, b) => b.rank - a.rank);
  if (c1.rank === c2.rank) {
    return `Pocket Pair (${c1.name}s)`;
  }
  const suited = c1.suit === c2.suit ? " Suited" : "";
  return `High Card ${c1.name}${suited}`;
}

export default function TexasHoldemPage() {
  const { tokens: rewardTokens } = useGameTokens(0);
  const { chips: playerTokens, setChips: setPlayerTokens } = useCasinoChips(1000);
  const tokensLoading = false;
  const [aiTokens, setAiTokens] = useState<number>(1000);
  const [pot, setPot] = useState<number>(0);
  const [currentBet, setCurrentBet] = useState<number>(0);
  const [playerContribution, setPlayerContribution] = useState<number>(0);
  const [aiContribution, setAiContribution] = useState<number>(0);

  const [playerHand, setPlayerHand] = useState<PokerCard[]>([]);
  const [aiHand, setAiHand] = useState<PokerCard[]>([]);
  const [communityCards, setCommunityCards] = useState<PokerCard[]>([]);

  const [phase, setPhase] = useState<Phase>("preflop");
  const [isPlayerTurn, setIsPlayerTurn] = useState<boolean>(true);
  const [revealAiHand, setRevealAiHand] = useState<boolean>(false);

  const [gameMessage, setGameMessage] = useState<string>("Welcome to the Table");
  const [aiActionText, setAiActionText] = useState<string>("");
  const [raiseInput, setRaiseInput] = useState<string>("50");

  const deckRef = useRef<PokerCard[]>([]);
  const timerRef = useRef<number | null>(null);
  const initializedRef = useRef<boolean>(false);

  const clearPendingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startNewHand = useCallback(
    (pStartingTokens: number, aStartingTokens: number) => {
      clearPendingTimer();
      if (pStartingTokens <= 0 || aStartingTokens <= 0) {
        setPhase("showdown");
        setIsPlayerTurn(false);
        setGameMessage(
          pStartingTokens <= 0
            ? "Collect tokens by purchasing from Cards section or clicking Buy Tokens above!"
            : "You bankrupted the AI! Click New AI Opponent to keep playing.",
        );
        return;
      }

      const freshDeck = createShuffledDeck();
      const pCards = [freshDeck.pop()!, freshDeck.pop()!];
      const aCards = [freshDeck.pop()!, freshDeck.pop()!];
      deckRef.current = freshDeck;

      const pBlind = Math.min(BLIND, pStartingTokens);
      const aBlind = Math.min(BLIND, aStartingTokens);
      const initialPot = pBlind + aBlind;

      setPlayerHand(pCards);
      setAiHand(aCards);
      setCommunityCards([]);
      setRevealAiHand(false);

      setPlayerTokens(pStartingTokens - pBlind);
      setAiTokens(aStartingTokens - aBlind);
      setPot(initialPot);
      setCurrentBet(Math.max(pBlind, aBlind));
      setPlayerContribution(pBlind);
      setAiContribution(aBlind);

      setPhase("preflop");
      setIsPlayerTurn(true);
      setAiActionText("Posted Blind (20)");
      setGameMessage("Preflop — Your turn to act");
    },
    [clearPendingTimer, setPlayerTokens],
  );

  useEffect(() => {
    return () => clearPendingTimer();
  }, [clearPendingTimer]);

  useEffect(() => {
    if (!tokensLoading && !initializedRef.current) {
      initializedRef.current = true;
      startNewHand(playerTokens, 1000);
    }
  }, [tokensLoading, playerTokens, startNewHand]);

  const resolveShowdown = useCallback(
    (
      pCards: PokerCard[],
      aCards: PokerCard[],
      commCards: PokerCard[],
      finalPot: number,
      pTok: number,
      aTok: number,
    ) => {
      setPhase("showdown");
      setRevealAiHand(true);
      setIsPlayerTurn(false);

      const pEval = evaluate7Cards(pCards, commCards);
      const aEval = evaluate7Cards(aCards, commCards);

      if (!pEval || !aEval) return;

      if (pEval.score > aEval.score) {
        setPlayerTokens(pTok + finalPot);
        setGameMessage(`You win ${finalPot} tokens with ${pEval.name}!`);
        setAiActionText(`AI had ${aEval.name}`);
      } else if (aEval.score > pEval.score) {
        setAiTokens(aTok + finalPot);
        setGameMessage(`AI wins ${finalPot} tokens with ${aEval.name}!`);
        setAiActionText(`AI shows ${aEval.name}`);
      } else {
        const half = Math.floor(finalPot / 2);
        setPlayerTokens(pTok + half);
        setAiTokens(aTok + (finalPot - half));
        setGameMessage(`Split Pot! Both have ${pEval.name}.`);
        setAiActionText(`Tie (${aEval.name})`);
      }
    },
    [],
  );

  const advanceStreet = useCallback(
    (
      currentPhase: Phase,
      pCards: PokerCard[],
      aCards: PokerCard[],
      commCards: PokerCard[],
      currentPot: number,
      pTok: number,
      aTok: number,
    ) => {
      setCurrentBet(0);
      setPlayerContribution(0);
      setAiContribution(0);

      if (currentPhase === "preflop") {
        const flop = [deckRef.current.pop()!, deckRef.current.pop()!, deckRef.current.pop()!];
        const nextComm = [...commCards, ...flop];
        setCommunityCards(nextComm);
        setPhase("flop");
        if (pTok === 0 || aTok === 0) {
          timerRef.current = window.setTimeout(() => {
            advanceStreet("flop", pCards, aCards, nextComm, currentPot, pTok, aTok);
          }, 700);
        } else {
          setIsPlayerTurn(true);
          setGameMessage("Flop dealt — Your turn");
        }
      } else if (currentPhase === "flop") {
        const turn = deckRef.current.pop()!;
        const nextComm = [...commCards, turn];
        setCommunityCards(nextComm);
        setPhase("turn");
        if (pTok === 0 || aTok === 0) {
          timerRef.current = window.setTimeout(() => {
            advanceStreet("turn", pCards, aCards, nextComm, currentPot, pTok, aTok);
          }, 700);
        } else {
          setIsPlayerTurn(true);
          setGameMessage("Turn dealt — Your turn");
        }
      } else if (currentPhase === "turn") {
        const river = deckRef.current.pop()!;
        const nextComm = [...commCards, river];
        setCommunityCards(nextComm);
        setPhase("river");
        if (pTok === 0 || aTok === 0) {
          timerRef.current = window.setTimeout(() => {
            resolveShowdown(pCards, aCards, nextComm, currentPot, pTok, aTok);
          }, 700);
        } else {
          setIsPlayerTurn(true);
          setGameMessage("River dealt — Final betting round");
        }
      } else if (currentPhase === "river") {
        resolveShowdown(pCards, aCards, commCards, currentPot, pTok, aTok);
      }
    },
    [resolveShowdown],
  );

  const triggerAiTurn = useCallback(
    (
      currentPhase: Phase,
      pCards: PokerCard[],
      aCards: PokerCard[],
      commCards: PokerCard[],
      currentPot: number,
      betLevel: number,
      pContrib: number,
      aContrib: number,
      pTok: number,
      aTok: number,
      playerJustRaised: boolean,
    ) => {
      setIsPlayerTurn(false);
      setGameMessage("Opponent is thinking...");

      timerRef.current = window.setTimeout(() => {
        const toCall = Math.max(0, betLevel - aContrib);

        // Evaluate AI hand strength
        let handStrength = 0; // 0 = weak, 1 = medium, 2 = strong
        if (commCards.length >= 3) {
          const evalHand = evaluate7Cards(aCards, commCards);
          if (evalHand) {
            if (evalHand.category >= 2) handStrength = 2;
            else if (evalHand.category === 1) handStrength = 1;
          }
        } else {
          const [c1, c2] = aCards;
          if (c1.rank === c2.rank || c1.rank >= 12 || c2.rank >= 12) handStrength = 1;
          if (c1.rank === c2.rank && c1.rank >= 10) handStrength = 2;
        }

        if (toCall > 0) {
          // AI faces a bet/raise from player
          if (toCall > aTok && handStrength === 0 && Math.random() < 0.45) {
            // Fold
            setAiActionText("AI Folds");
            setPlayerTokens(pTok + currentPot);
            setPhase("showdown");
            setGameMessage(`Opponent folded! You win ${currentPot} tokens!`);
            return;
          }

          if (toCall >= 150 && handStrength === 0 && Math.random() < 0.5) {
            setAiActionText("AI Folds");
            setPlayerTokens(pTok + currentPot);
            setPhase("showdown");
            setGameMessage(`Opponent folded! You win ${currentPot} tokens!`);
            return;
          }

          // Call (or raise if strong and not already re-raised)
          const actualCall = Math.min(toCall, aTok);
          const nextAiTok = aTok - actualCall;
          const nextPot = currentPot + actualCall;
          const nextAiContrib = aContrib + actualCall;

          if (!playerJustRaised && handStrength === 2 && nextAiTok >= 40 && pTok > 0 && Math.random() < 0.4) {
            const aiRaise = Math.min(40, nextAiTok, pTok);
            const finalAiTok = nextAiTok - aiRaise;
            const finalPot = nextPot + aiRaise;
            const finalAiContrib = nextAiContrib + aiRaise;

            setAiTokens(finalAiTok);
            setPot(finalPot);
            setAiContribution(finalAiContrib);
            setCurrentBet(finalAiContrib);
            setAiActionText(`AI Raises +${aiRaise}`);
            setIsPlayerTurn(true);
            setGameMessage(`AI raised by ${aiRaise}. Your turn!`);
            return;
          }

          setAiTokens(nextAiTok);
          setPot(nextPot);
          setAiContribution(nextAiContrib);
          setAiActionText(`AI Calls ${actualCall}`);

          advanceStreet(currentPhase, pCards, aCards, commCards, nextPot, pTok, nextAiTok);
        } else {
          // AI can check or bet
          if (handStrength >= 1 && aTok >= 40 && pTok > 0 && Math.random() < 0.35) {
            const aiBet = Math.min(40, aTok, pTok);
            const nextAiTok = aTok - aiBet;
            const nextPot = currentPot + aiBet;
            const nextAiContrib = aContrib + aiBet;

            setAiTokens(nextAiTok);
            setPot(nextPot);
            setAiContribution(nextAiContrib);
            setCurrentBet(nextAiContrib);
            setAiActionText(`AI Bets ${aiBet}`);
            setIsPlayerTurn(true);
            setGameMessage(`AI bet ${aiBet} tokens. Your turn!`);
            return;
          }

          setAiActionText("AI Checks");
          advanceStreet(currentPhase, pCards, aCards, commCards, currentPot, pTok, aTok);
        }
      }, 650);
    },
    [advanceStreet],
  );

  const handleFold = () => {
    if (!isPlayerTurn || phase === "showdown") return;
    clearPendingTimer();
    setAiTokens((prev) => prev + pot);
    setPhase("showdown");
    setIsPlayerTurn(false);
    setAiActionText("Wins Pot");
    setGameMessage("You folded. Opponent wins the pot.");
  };

  const handleCheckCall = () => {
    if (!isPlayerTurn || phase === "showdown") return;
    const toCall = Math.max(0, currentBet - playerContribution);
    const actualCall = Math.min(toCall, playerTokens);

    const nextPlayerTokens = playerTokens - actualCall;
    const nextPot = pot + actualCall;
    const nextPlayerContrib = playerContribution + actualCall;

    setPlayerTokens(nextPlayerTokens);
    setPot(nextPot);
    setPlayerContribution(nextPlayerContrib);

    if (toCall > 0) {
      // Player called AI's bet/raise -> round of betting complete, advance street
      advanceStreet(phase, playerHand, aiHand, communityCards, nextPot, nextPlayerTokens, aiTokens);
    } else {
      // Player checked -> AI gets to act
      triggerAiTurn(
        phase,
        playerHand,
        aiHand,
        communityCards,
        nextPot,
        currentBet,
        nextPlayerContrib,
        aiContribution,
        nextPlayerTokens,
        aiTokens,
        false,
      );
    }
  };

  const handleRaise = () => {
    if (!isPlayerTurn || phase === "showdown") return;
    const raiseAmount = parseInt(raiseInput, 10);
    if (Number.isNaN(raiseAmount) || raiseAmount <= 0) {
      setGameMessage("Enter a valid raise amount.");
      return;
    }

    const toCall = Math.max(0, currentBet - playerContribution);
    const totalNeeded = toCall + raiseAmount;

    if (totalNeeded > playerTokens) {
      setGameMessage("Not enough tokens for that raise!");
      return;
    }

    const nextPlayerTokens = playerTokens - totalNeeded;
    const nextPot = pot + totalNeeded;
    const nextPlayerContrib = playerContribution + totalNeeded;
    const nextBetLevel = Math.max(currentBet, nextPlayerContrib);

    setPlayerTokens(nextPlayerTokens);
    setPot(nextPot);
    setPlayerContribution(nextPlayerContrib);
    setCurrentBet(nextBetLevel);

    triggerAiTurn(
      phase,
      playerHand,
      aiHand,
      communityCards,
      nextPot,
      nextBetLevel,
      nextPlayerContrib,
      aiContribution,
      nextPlayerTokens,
      aiTokens,
      true,
    );
  };

  const handleNextHand = () => {
    startNewHand(playerTokens, aiTokens);
  };

  const handleRestartGame = () => {
    if (playerTokens <= 0) {
      startNewHand(1000, 1000);
    } else {
      startNewHand(playerTokens, 1000);
    }
  };

  const currentHandEvaluationText = (() => {
    if (playerHand.length === 0) return "-";
    if (communityCards.length >= 3) {
      const evalHand = evaluate7Cards(playerHand, communityCards);
      return evalHand ? evalHand.name : "-";
    }
    return describePreflopHand(playerHand);
  })();

  const toCallAmount = Math.max(0, currentBet - playerContribution);
  const checkCallLabel = toCallAmount > 0 ? `Call ${Math.min(toCallAmount, playerTokens)}` : "Check";
  const isBankruptState = phase === "showdown" && (playerTokens <= 0 || aiTokens <= 0);

  return (
    <div className="mx-auto flex min-h-[calc(100vh-62px)] w-full max-w-6xl flex-col justify-between px-4 pt-6 pb-28 sm:px-6 overflow-x-hidden">
      <style>{`
        .poker-table {
          background: radial-gradient(ellipse at center, #259656 0%, #177245 100%);
          box-shadow: inset 0 0 40px rgba(0,0,0,0.45), 0 6px 0 #232931;
          border: 6px solid #232931;
          outline: 5px solid #f7be2b;
          border-radius: 999px;
        }
        @media (max-width: 768px) {
          .poker-table {
            border-radius: 32px;
          }
        }
        .card-enter {
          animation: dealCard 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards;
          opacity: 0;
          transform: translateY(-30px) scale(0.8) rotate(-10deg);
        }
        @keyframes dealCard {
          to {
            opacity: 1;
            transform: translateY(0) scale(1) rotate(0deg);
          }
        }
        .playing-card {
          width: 4rem;
          height: 5.6rem;
          flex-shrink: 0;
          border-radius: 0.75rem;
          border: 2.5px solid #232931;
          box-shadow: 0 3px 0 #232931;
          background-color: white;
          position: relative;
          user-select: none;
        }
        @media (min-width: 640px) {
          .playing-card {
            width: 5rem;
            height: 7rem;
          }
        }
        .card-hidden {
          background: linear-gradient(180deg, #60c6ff 0%, #2ca6ea 100%);
          border: 2.5px solid #232931;
          background-image: repeating-linear-gradient(45deg, transparent, transparent 8px, rgba(255,255,255,0.22) 8px, rgba(255,255,255,0.22) 16px);
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .chip {
          width: 24px;
          height: 24px;
          border-radius: 50%;
          border: 2.5px solid #232931;
          background: linear-gradient(180deg, #ff7e52 0%, #f05d30 100%);
          display: inline-block;
          box-shadow: 0 2px 0 #232931;
        }
      `}</style>

      {/* Quick Game Switcher & Header */}
      <header className="text-center mb-5 flex flex-col items-center gap-4">
        <GameRewardsBar
          activeGame="texas-holdem"
          tokens={rewardTokens}
          defaultExpanded={true}
        />

        <div>
          <span className="gui-counter-blue px-2.5 py-0.5 text-[11px] uppercase tracking-wider">FoxyCards Casino</span>
          <h1 className="gui-canvas-title mt-1.5 text-3xl sm:text-4xl font-bold">
            Texas Hold&apos;em
          </h1>
        </div>
      </header>

      {/* Main Game Area */}
      <main className="flex-1 w-full max-w-5xl mx-auto relative flex flex-col items-center justify-center">
        {/* The Table */}
        <div className="poker-table w-full max-w-4xl min-h-[480px] flex flex-col justify-between relative p-6 sm:p-10 mb-6">
          {/* AI Opponent Area (Top) */}
          <div className="flex flex-col items-center gap-2 -mt-4 z-10">
            <div className="gui-panel px-4 py-1.5 rounded-full flex items-center gap-3">
              <div className="gui-badge-coin gui-badge-coin-orange w-8 h-8 font-display text-xs font-bold">
                AI
              </div>
              <div className="flex flex-col text-left">
                <span className="text-[11px] text-[#5c6672] font-bold uppercase">Opponent</span>
                <span className="font-display text-[#232931] font-bold text-sm">
                  💰{" "}
                  <span id="ai-tokens" data-testid="text-ai-tokens" className="font-mono">
                    {aiTokens}
                  </span>
                </span>
              </div>
            </div>

            <div id="ai-hand" className="flex gap-2 justify-center h-24 sm:h-28 items-center">
              {aiHand.map((card, idx) =>
                revealAiHand ? (
                  <div
                    key={`ai-card-${idx}-${card.suit}-${card.rank}`}
                    className="card-enter playing-card flex flex-col justify-between p-1 sm:p-2"
                    style={{ animationDelay: `${idx * 100}ms` }}
                    data-testid={`ai-card-${idx}`}
                  >
                    <div className={`${SUIT_COLORS[card.suit]} text-sm sm:text-lg font-bold leading-none`}>
                      {card.name}
                      <br />
                      <span className="text-xs sm:text-base">{card.suit}</span>
                    </div>
                    <div className={`${SUIT_COLORS[card.suit]} text-3xl flex justify-center items-center h-full`}>
                      {card.suit}
                    </div>
                    <div
                      className={`${SUIT_COLORS[card.suit]} text-sm sm:text-lg font-bold leading-none text-right rotate-180`}
                    >
                      {card.name}
                      <br />
                      <span className="text-xs sm:text-base">{card.suit}</span>
                    </div>
                  </div>
                ) : (
                  <div
                    key={`ai-hidden-${idx}`}
                    className="card-enter playing-card card-hidden"
                    style={{ animationDelay: `${idx * 100}ms` }}
                    data-testid={`ai-card-hidden-${idx}`}
                  >
                    <div className="font-display font-bold text-xl text-white drop-shadow-[0_2px_0_#232931]">FC</div>
                  </div>
                ),
              )}
            </div>

            <div
              id="ai-action-text"
              data-testid="text-ai-action"
              className="h-6 font-display text-sm font-bold text-[#ffdc66] drop-shadow-[0_1.5px_0_#232931]"
            >
              {aiActionText}
            </div>
          </div>

          {/* Community Cards & Pot (Center) */}
          <div className="flex flex-col items-center gap-4 my-4 z-10">
            <div className="flex flex-col items-center">
              <span className="font-display text-xs text-white font-bold uppercase tracking-[0.2em] mb-1 drop-shadow-[0_1.5px_0_#232931]">
                Total Pot
              </span>
              <div className="gui-panel-gold px-6 py-2 rounded-full flex items-center gap-2">
                <div className="chip" />
                <span
                  id="pot-display"
                  data-testid="text-pot-display"
                  className="font-display text-[#232931] font-bold text-xl sm:text-2xl tabular-nums"
                >
                  {pot}
                </span>
              </div>
            </div>

            <div
              id="community-cards"
              className="flex gap-1.5 sm:gap-2 justify-center h-24 sm:h-28 items-center"
            >
              {[0, 1, 2, 3, 4].map((slotIdx) => {
                const card = communityCards[slotIdx];
                if (!card) {
                  return (
                    <div
                      key={`comm-empty-${slotIdx}`}
                      className="playing-card border-[2.5px] border-dashed border-white/45 bg-black/10 shadow-none"
                      data-testid={`community-slot-empty-${slotIdx}`}
                    />
                  );
                }
                return (
                  <div
                    key={`comm-${slotIdx}-${card.suit}-${card.rank}`}
                    className="card-enter playing-card flex flex-col justify-between p-1 sm:p-2"
                    style={{ animationDelay: `${slotIdx * 80}ms` }}
                    data-testid={`community-card-${slotIdx}`}
                  >
                    <div className={`${SUIT_COLORS[card.suit]} text-sm sm:text-lg font-bold leading-none`}>
                      {card.name}
                      <br />
                      <span className="text-xs sm:text-base">{card.suit}</span>
                    </div>
                    <div className={`${SUIT_COLORS[card.suit]} text-3xl flex justify-center items-center h-full`}>
                      {card.suit}
                    </div>
                    <div
                      className={`${SUIT_COLORS[card.suit]} text-sm sm:text-lg font-bold leading-none text-right rotate-180`}
                    >
                      {card.name}
                      <br />
                      <span className="text-xs sm:text-base">{card.suit}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div
              id="game-message"
              data-testid="text-holdem-message"
              className="min-h-8 text-center font-display text-lg sm:text-xl font-bold text-white drop-shadow-[0_2px_0_#232931] transition-all duration-300"
            >
              {gameMessage}
            </div>
          </div>

          {/* Player Area (Bottom) */}
          <div className="flex flex-col items-center gap-2 -mb-4 z-10">
            <div id="player-hand" className="flex gap-2 justify-center h-24 sm:h-28 items-center">
              {playerHand.length === 0 ? (
                <>
                  <div className="playing-card border-[2.5px] border-dashed border-white/45 bg-black/10 shadow-none" />
                  <div className="playing-card border-[2.5px] border-dashed border-white/45 bg-black/10 shadow-none" />
                </>
              ) : (
                playerHand.map((card, idx) => (
                  <div
                    key={`player-card-${idx}-${card.suit}-${card.rank}`}
                    className="card-enter playing-card flex flex-col justify-between p-1 sm:p-2"
                    style={{ animationDelay: `${idx * 100}ms` }}
                    data-testid={`holdem-player-card-${idx}`}
                  >
                    <div className={`${SUIT_COLORS[card.suit]} text-sm sm:text-lg font-bold leading-none`}>
                      {card.name}
                      <br />
                      <span className="text-xs sm:text-base">{card.suit}</span>
                    </div>
                    <div className={`${SUIT_COLORS[card.suit]} text-3xl flex justify-center items-center h-full`}>
                      {card.suit}
                    </div>
                    <div
                      className={`${SUIT_COLORS[card.suit]} text-sm sm:text-lg font-bold leading-none text-right rotate-180`}
                    >
                      {card.name}
                      <br />
                      <span className="text-xs sm:text-base">{card.suit}</span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="gui-panel px-4 py-1.5 rounded-full flex items-center gap-3 mt-2">
              <div className="flex flex-col text-right">
                <span className="text-[11px] text-[#5c6672] font-bold uppercase">You</span>
                <span className="font-display text-[#232931] font-bold text-sm">
                  💰{" "}
                  <span id="player-tokens" data-testid="text-player-tokens" className="font-mono">
                    {playerTokens}
                  </span>
                </span>
              </div>
              <div className="gui-badge-coin w-8 h-8 font-display text-xs font-bold">
                P1
              </div>
            </div>
          </div>
        </div>

        {/* Controls Bar */}
        <div className="fixed bottom-0 left-0 w-full bg-white border-t-[3px] border-[#232931] px-4 py-3 shadow-[0_-4px_0_rgba(35,41,49,0.2)] z-40">
          <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
            {/* Hand Info */}
            <div className="text-[#5c6672] text-xs sm:text-sm font-bold">
              Current Hand:{" "}
              <span
                id="current-hand-eval"
                data-testid="text-current-hand-eval"
                className="gui-counter-blue ml-1 text-xs"
              >
                {currentHandEvaluationText}
              </span>
            </div>

            {/* Action Buttons */}
            {phase !== "showdown" && (
              <div
                id="controls-betting"
                className="flex-1 flex justify-center gap-2 sm:gap-3 w-full"
              >
                <button
                  id="btn-fold"
                  type="button"
                  data-testid="btn-holdem-fold"
                  disabled={!isPlayerTurn}
                  onClick={handleFold}
                  className="gui-btn gui-btn-white flex-1 max-w-[100px] h-11 px-3 text-xs sm:text-sm uppercase"
                >
                  Fold
                </button>
                <button
                  id="btn-check-call"
                  type="button"
                  data-testid="btn-holdem-check-call"
                  disabled={!isPlayerTurn}
                  onClick={handleCheckCall}
                  className="gui-btn gui-btn-blue flex-1 max-w-[130px] h-11 px-3 text-xs sm:text-sm uppercase"
                >
                  {checkCallLabel}
                </button>

                <div className="flex items-center gap-2 flex-1 max-w-[200px]">
                  <input
                    type="number"
                    id="raise-input"
                    data-testid="input-holdem-raise"
                    value={raiseInput}
                    min={10}
                    step={10}
                    onChange={(e) => setRaiseInput(e.target.value)}
                    className="gui-input w-full h-11 px-2 font-bold text-center"
                  />
                  <button
                    id="btn-raise"
                    type="button"
                    data-testid="btn-holdem-raise"
                    disabled={!isPlayerTurn || playerTokens <= toCallAmount}
                    onClick={handleRaise}
                    className="gui-btn gui-btn-orange h-11 px-4 text-xs sm:text-sm uppercase"
                  >
                    Raise
                  </button>
                </div>
              </div>
            )}

            {/* Next Hand Button */}
            {phase === "showdown" && !isBankruptState && (
              <div id="controls-next" className="w-full sm:w-auto flex justify-center">
                <button
                  id="btn-next-hand"
                  type="button"
                  data-testid="btn-holdem-next-hand"
                  onClick={handleNextHand}
                  className="gui-btn gui-btn-orange w-full sm:w-auto h-11 px-8 text-sm uppercase tracking-wide"
                >
                  Deal Next Hand
                </button>
              </div>
            )}

            {/* Bankrupt or New AI Opponent */}
            {isBankruptState && (
              <div id="controls-restart" className="w-full sm:w-auto flex flex-wrap justify-center gap-2">
                {playerTokens <= 0 ? (
                  <>
                    <button
                      id="btn-reload-chips"
                      type="button"
                      data-testid="btn-holdem-reload-chips"
                      onClick={handleRestartGame}
                      className="gui-btn gui-btn-orange h-10 px-5 uppercase tracking-wide text-xs sm:text-sm"
                    >
                      🪙 Reload 1,000 Chips
                    </button>
                    <Link
                      href="/games/rewards#buy-tokens"
                      data-testid="btn-holdem-buy-tokens"
                      className="gui-btn gui-btn-yellow h-10 px-5 uppercase tracking-wide text-xs sm:text-sm"
                    >
                      🎟️ Buy Reward Points
                    </Link>
                    <Link
                      href="/cards"
                      data-testid="btn-holdem-buy-cards"
                      className="gui-btn gui-btn-blue h-10 px-5 uppercase tracking-wide text-xs sm:text-sm"
                    >
                      💳 Buy Cards (+1,000 Pts)
                    </Link>
                  </>
                ) : (
                  <button
                    id="btn-restart"
                    type="button"
                    data-testid="btn-holdem-restart"
                    onClick={handleRestartGame}
                    className="gui-btn gui-btn-yellow w-full sm:w-auto h-11 px-7 text-sm uppercase tracking-wide"
                  >
                    New AI Opponent (Keep Chips)
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
