// Simpatico: a party game by Alexander and Rowan (4–6 players). "Find out who your real friends are!"
// The rules engine and question deck, kept free of networking so they can be tested on their own.
//
// Everyone starts with 10 tokens in their own color. Each turn one of three activities is picked
// at random (the printed game rolls a die), or it's always the one the host chose, and players who are "in sync" exchange tokens: each gives the other one of
// their own. So two players always hold the same number of each other's tokens, and the game is
// won by a pair: the two players holding the most of each other's tokens. It ends when anyone runs out of tokens.
//
//  - Match up (self-reflection): everyone answers for themselves; every two players who give the
//    same answer exchange.
//  - Reputation (self-perception): everyone else answers about the dealer; the dealer then predicts
//    what each of them said, and exchanges with each one predicted correctly.
//  - Other's shoes (empathy): the dealer answers about themselves; everyone else predicts that
//    answer, and the dealer exchanges with each one who got it.
//
// The question cards are statements, in two printed decks (personality, and values & opinions);
// each player's six answer cards are a scale from strongly disagree to strongly agree (no middle,
// so nobody can sit on the fence).

const TOKENS = 10; // the printed game has 15; 10 makes for a shorter game
const ACTIVITIES = {
  match: { name: 'Match up', kind: 'self-reflection', icon: 'mirror' },
  reputation: { name: 'Reputation', kind: 'self-perception', icon: 'speech' },
  shoes: { name: "Other's shoes", kind: 'empathy', icon: 'shoe' },
};

/** The styles of play a host can choose: every activity, picked at random each turn (the printed game), or just one of them. */
const STYLES = { mix: Object.keys(ACTIVITIES), match: ['match'], reputation: ['reputation'], shoes: ['shoes'] };
const styleOf = (name) => (Object.hasOwn(STYLES, name) ? name : 'mix');

/** The answer cards, from 0 (strongly disagree) to 5 (strongly agree). */
const SCALE = ['Strongly disagree', 'Disagree', 'Slightly disagree', 'Slightly agree', 'Agree', 'Strongly agree'];

/** 40 more personality cards. They were printed with the values deck, but they ask about personality, so they're dealt with that one. */
const MORE_PERSONALITY = [
  "I feel energized after spending time in large groups.",
  "I prefer to think out loud with others rather than silently and privately.",
  "I enjoy working the room at parties or events.",
  "I prefer having a wide social circle over a few close friendships.",
  "I find small talk easy and enjoyable.",
  "I like being the center of attention.",
  "I make friends quickly and easily.",
  "I recharge by being around people rather than having alone time.",
  "I prefer brainstorming with others to solve problems.",
  "I prefer a bustling coffee shop over a quiet corner to work.",
  "I focus more on what is rather than what could be.",
  "I prefer following a proven recipe over experimenting with ingredients.",
  "I trust concrete facts more than my gut feelings.",
  "I'm more interested in practical applications than theoretical possibilities.",
  "I prefer step-by-step instructions over figuring things out as I go.",
  "I would rather discuss current events than future possibilities.",
  "I notice small details rather than focusing on the big picture.",
  "I'm more drawn to realistic stories than fantasy or sci-fi.",
  "I prefer hands-on experience over conceptual learning.",
  "I prefer planning a trip with a detailed itinerary.",
  "I prioritize logic over how people will feel when making decisions.",
  "I would rather be respected for my competence than liked for my warmth.",
  "I value truth more than tact.",
  "I focus on being right rather than maintaining harmony in arguments.",
  "I prefer receiving honest criticism over gentle encouragement.",
  "I make decisions with my head rather than my heart.",
  "I prefer to analyze situations objectively rather than consider personal values.",
  "I value consistency and principles over flexibility and empathy.",
  "I'm more impressed by efficiency than kindness.",
  "I would rather give practical advice than emotional support.",
  "I prefer having a plan over keeping my options open.",
  "I like to finish projects well ahead of deadlines.",
  "I like making to-do lists.",
  "I would rather have things decided than leave them open-ended.",
  "I prefer structure and routine over spontaneity and flexibility.",
  "I'm energized by completing tasks rather than starting new ones.",
  "I prefer to organize my weekend in advance.",
  "I prefer closure and resolution over exploration and possibility.",
  "I would rather stick to a budget than spend freely as opportunities arise.",
  "I would rather arrive early and prepared than just-in-time and adaptable.",
];

/** The "values & opinions" deck: statements about society, morals, politics and old sayings. */
const VALUES = [
  "Social media has done more harm than good for society.",
  "I could easily go a week without my phone.",
  "I prefer texting over talking on the phone.",
  "Everyone should go to therapy.",
  "I think tipping norms have gotten out of control.",
  "I'm comfortable talking about my salary with coworkers.",
  "I think a four-day work week should be standard.",
  "I think people are generally good at heart.",
  "I think we should prioritize the environment over economic growth.",
  "I think cancel culture has gone too far.",
  "I believe hard work matters more than natural talent.",
  "The government should provide universal healthcare for all citizens.",
  "Lower taxes are more important than increased government services.",
  "We need stronger regulations on big corporations.",
  "The free market solves problems better than government intervention.",
  "I support banning assault-style weapons.",
  "We should provide a pathway to citizenship for undocumented immigrants.",
  "Illegal immigration is a serious threat to our country.",
  "Immigration strengthens America.",
  "We should limit legal immigration numbers.",
  "I support a woman's right to choose abortion.",
  "I spend a lot of time choosing what movie to watch.",
  "Parents should have more control over what's taught in schools.",
  "America's founders were heroes who created the greatest nation on earth.",
  "Vaccine mandates violate personal freedom.",
  "Preventing suffering should be our top priority as a society.",
  "I feel personally responsible when I see someone struggling and don't help.",
  "Emotional safety is just as important as physical safety.",
  "Respect for authority is a fundamental value.",
  "Traditions exist for good reasons and shouldn't be discarded lightly.",
  "Children should always obey their parents.",
  "Society works best when people know their place in the hierarchy.",
  "I respect people who have earned positions of authority and expertise.",
  "Questioning authority is often necessary and healthy.",
  "Respecting your elders is very important.",
  "Some institutions are sacred and should be protected from criticism.",
  "Some acts are just wrong, even if they don't hurt anyone.",
  "The human body is sacred and should be treated with reverence.",
  "I'm disgusted by things that seem unnatural.",
  "Purity and cleanliness are important moral values.",
  "I'm bothered when people treat serious or holy things casually.",
  "Individual freedom should be protected above almost everything else.",
  "I hate feeling like someone is trying to boss me around.",
  "People should be free to make their own choices, even bad ones.",
  "I'm suspicious of anyone who has power over others.",
  "Standing up to bullies and tyrants is a moral duty.",
  "Sometimes, pacifism is morally unjustifiable.",
  "Sometimes violence is morally necessary.",
  "I value independence and self-reliance above security.",
  "Some moral truths are absolute and universal, not relative to culture.",
  "Gut feelings about right and wrong are often more reliable than logical reasoning.",
  "It's sometimes necessary to help people against their will.",
  "People who made poor choices deserve the same help as victims of injustice.",
  "It's wrong to let someone fail if they've put in the effort.",
  "Punishment is medieval.",
  "We should redistribute wealth to help the poor, even if the rich earned it fairly.",
  "I would report a family member who committed a serious crime.",
  "I would testify against a close friend if they hurt an innocent person.",
  "Expertise should inform decisions, not dictate them.",
  "The ends justify the means.",
  "I support some politicians across the political aisle.",
  "People should be free to make self-destructive choices.",
  "Protecting people from themselves is sometimes necessary.",
  "Diversity goals sometimes conflict with meritocratic values.",
  "Listening to the audiobook counts as reading it.",
  "Euthanasia should be legal.",
  "Hell is other people.",
  "The unexamined life is not worth living.",
  "Nice guys finish last.",
  "You have to fake it till you make it.",
  "You can't trust anyone completely.",
  "It's better to have loved and lost than never to have loved at all.",
  "People don't change.",
  "The more things change the more they stay the same.",
  "Money is the root of all evil.",
  "The customer is always right.",
  "If you love what you do, you'll never work a day in your life.",
  "Time is money.",
  "It's better to ask for forgiveness than permission.",
  "What you don't know can't hurt you.",
  "The pen is mightier than the sword.",
  "It's better to give than to receive.",
  "We'd have been better off without the industrial revolution.",
  "What goes around comes around.",
  "Time heals all wounds.",
  "Men and women can't just be friends.",
  "You catch more flies with honey than vinegar.",
  "Slow and steady wins the race.",
  "There are two sides to every story.",
  "The average person is better off now than 100 years ago.",
  "The average person is better off now than 200 years ago.",
  "The average person is better off now than 500 years ago.",
  "The average person is better off now than 50 years ago.",
  "The average person is better off now than 25 years ago.",
  "Those across the political aisle have a lot of valid points.",
  "Using plastic is immoral.",
  "Owning a car is immoral.",
  "Everyone above the poverty line is morally obliged to give 10% to charity.",
  "All donations should be anonymous.",
  "We should love our enemies.",
  "It's easier for a camel to go through the eye of a needle than for a rich person to enter heaven.",
  "Only the faultless should criticise others.",
  "If someone takes your coat, you should give them your shirt too.",
  "One should pay their taxes without complaint.",
  "Violence is morally permissible in self defense.",
  "The invention of the atom bomb has led to fewer or smaller wars.",
  "One should pray in private, never in public.",
  "Drone warfare is more ethical than traditional combat.",
  "No one should be allowed to have more money than they can spend.",
  "The pharmaceutical industry does more harm than good.",
  "Mental illnesses are over diagnosed.",
  "People should be allowed to sell their organs.",
  "Those who refuse to vaccinate should be heavily fined or face jail time.",
  "Standardized tests are needed to find and fix achievement gaps.",
  "IQ tests are worthless.",
  "Some people are born smarter than others.",
  "Cultural appropriation is just cultural exchange.",
  "Capitalism has been a net-positive force.",
  "We'd have been better off without the American revolution.",
  "I see beauty where others don't.",
  "I act on whims.",
  "Things go better when I take the lead.",
  "I really feel other people's sadness and worry.",
  "I find different viewpoints frustrating.",
  "I tend to do more than what's expected.",
  "I find it easy to deny myself the things I want.",
  "I often leave conversations worried I said something wrong.",
  "It's hard to get me riled up.",
  "I'm often the one who keeps the conversation going.",
];

/** The "personality" deck (160 prompts, October 2019). */
const PERSONALITY = [
  "I'm a worrier.",
  "I find it easy to make friends.",
  "I've got a good imagination.",
  "I'm a trusting person.",
  "When I finish something, it's done well.",
  "I've got a short fuse.",
  "I enjoy big parties and get-togethers.",
  "I believe that art is important.",
  "I use people, or manipulate them, when I need to.",
  "Messes really bother me.",
  "I'm often sad.",
  "I like to take charge.",
  "My emotions are deep and varied.",
  "I'm in the habit of looking for ways to help others.",
  "I don't break my promises.",
  "I think it's hard to approach people.",
  "I'm always doing something.",
  "I place a high value on routine.",
  "I enjoy being argumentative.",
  "I'm a hard worker.",
  "I like to indulge.",
  "I don't like a lot of excitement.",
  "I enjoy difficult reads.",
  "It's important for me to feel prepared.",
  "I often feel panicked.",
  "I brighten up the room.",
  "I vote for candidates who promise big change.",
  "I'm deeply affected when I see homeless people.",
  "I act on whims.",
  "I tend to focus on what might go wrong.",
  "I'm comfortable around others.",
  "I enjoy unrealistic/impractical ideas and plans.",
  "I assume that people's intentions are good.",
  "When I finish something, I'm proud of my work.",
  "I often feel irritated.",
  "At parties, I like to chat with a lot of people.",
  "I see beauty where others don't.",
  "I think it's necessary to cheat a little to get ahead.",
  "I tend to put things back when I've finished with them.",
  "I wouldn't like me, if I met me.",
  "Things go better when I take the lead.",
  "I really feel other people's sadness and worry.",
  "I worry about other's wellbeing.",
  "I don't mind telling a lie.",
  "I avoid drawing attention.",
  "I find different viewpoints frustrating.",
  "I like to stick with things I know.",
  "I often raise my voice.",
  "I tend to do more than what's expected.",
  "I find it easy to deny myself the things I want.",
  "When I travel, I make a list of ideas rather than an itinerary.",
  "I often leave conversations worried I said something wrong.",
  "When friends tell me about their worries, I instinctively offer emotional support rather than solutions.",
  "It's hard to get me riled up.",
  "I'm often the one who keeps the conversation going.",
  "After meeting someone new, I often worry about their impression of me.",
  "I find it boring to spend a day by myself.",
  "I focus on the big picture rather than details.",
  "I show my affection.",
  "Mistakes I made a long time ago still bother me.",
  "I spend a lot of time choosing what movie to watch.",
  "It's hard for me engage with people guided by their emotions.",
  "It takes a lot for me to feel panicked.",
  "I tune out when conversations turn philosophical.",
  "I'm okay with crying in front of other people.",
  "I'm attracted to busy, crowded places.",
  "I often find myself thinking about the distant future.",
  "I often wonder why the universe is here, rather than nothing.",
  "I listen to my heart.",
  "I often feel I should be doing much more to make the world better.",
  "It's important for me to get revenge.",
  "Time spent alone is more interesting than time spent with others.",
  "I spend a lot of time thinking about the meaning of movies and books.",
  "I know exactly what I need to be happy.",
  "I often wonder how my life could have been different.",
  "I don't think much about my future.",
  "I often think about how different I am from the person I used to be.",
  "I love to do something new and different every day.",
  "I often have feelings and ideas that are difficult to capture with words.",
  "Once I make a plan, I don't change it unless absolutely necessary.",
  "I enjoy things that are ambiguous or abstract.",
  "I find it uncomfortable to win games and contests.",
  "I like to let others win.",
  "When starting a project, I like to save as many decisions as possible for later.",
  "When I learn that someone thinks well of me, I feel sure their impression won't last.",
  "I find myself daydreaming when other people talk.",
  "I usually deviate from my plans.",
  "I believe it's important that people look out for themselves first, and others second.",
  "I often wonder about the meaning of life.",
  "I often talk about how things make me feel.",
  "I have often think about what my life will be like many years from now.",
  "I tend to think about what's ideal rather than what's \"realistic.\"",
  "I find it easy to relate to people from very different backgrounds.",
  "I work in bursts, rather than steadily and methodically.",
  "I look forward to partying after a long, tiring week.",
  "I often think about how new technologies can change human's way of life.",
  "Before I speak or act, I always contemplate how my words and actions will seem to other people.",
  "I stick to commitments I've made, even if I lose my interest or energy.",
  "I make it a priority never to be late.",
  "I make an effort to keep up with a wide circle of friends.",
  "I'm deeply engaged by movies with a lot of talking and no action.",
  "When there's a loud noise, or an unexpected sight, I'm the first to react.",
  "I think being compassionate is more important than seeking justice.",
  "I don't believe in absolutes.",
  "I believe that things go wrong when rules are followed too closely.",
  "I rarely feel excited.",
  "When making a decision, I examine how I feel more than how I think.",
  "I often think about the fate of humankind.",
  "I believe that the best plan is a flexible plan.",
  "I often wonder about the underlying causes of things.",
  "I prefer to make decisions quickly, rather than contemplating every possibility.",
  "When making a decision, I rely on reason more than feelings.",
  "I prefer to plan things out, rather than improvise.",
  "I like to spend my time off with other people.",
  "I always plan my words in my head before I speak.",
  "In conversations, I prefer to listen than to talk.",
  "I try to put every minute of my time to good use.",
  "I often think about the complexity of life.",
  "I prefer to have my own things, rather than sharing them.",
  "I always plan out exactly what I will say before I speak.",
  "I don't find it uncomfortable to eat alone in a restaurant.",
  "I frequently daydream about winning arguments with others.",
  "I'm judgmental about strangers.",
  "I'm uncomfortable with receiving help from strangers.",
  "I can only spend so much time with friends before I need to be alone.",
  "I feel a compulsory need to share things I like.",
  "I frequently dwell on my choice of words days or weeks after a conversation has ended.",
  "I find it difficult to do nothing.",
  "I typically have many projects in the works.",
  "It's important to me to finish one project before starting another.",
  "I'm good at keeping conversations going, and filling awkward silences.",
  "I find it hard to really comprehend my mortality.",
  "I often wonder why I was born when and where I was.",
  "I feel lucky.",
  "I frequently wonder what the world will look like in the far future.",
  "I often daydream about supernatural or fantastical things taking place.",
  "I don't believe there are \"good guys\" and \"bad guys.\"",
  "I love to chit chat.",
  "I frequently worry about not knowing what is expected of me.",
  "When someone says something I disagree with, I generally ask for more information.",
  "When someone says something I disagree with, I typically keep my opinion to myself.",
  "I'm more attuned to details than the big picture.",
  "I often play devil's advocate.",
  "I'm comfortable with pauses in conversation.",
  "I'd rather be thought of as nice than smart.",
  "I'd rather be thought of as accomplished than smart.",
  "I often think about those less fortunate.",
  "I often daydream about being a billionaire.",
  "I often daydream about living in a previous era.",
  "I often think about the size of the universe.",
  "I find hypotheticals and abstract thinking frustrating or pointless.",
  "I prefer to work on projects alone.",
  "I like to take my time to do a thing right.",
  "I like to improvise, and make progress by trial and error.",
  "I feel disrespected when someone forgets an appointment with me.",
  "I'm never bored.",
  "I would enjoy being a therapist more than being an engineer.",
  "When faced with a dilemma, I'd rather someone tell me what to do than make my own decision.",
  "I hide my feelings easily.",
];

/** The decks a game can use. Cards are numbered across all of them, in this order; saved games refer to those numbers. */
const QUESTIONS = [...MORE_PERSONALITY, ...VALUES, ...PERSONALITY];
const VALUES_AT = MORE_PERSONALITY.length;
const PERSONALITY_AT = VALUES_AT + VALUES.length;
const DECKS = {
  personality: { name: 'Personality', cards: [...PERSONALITY.map((_, i) => PERSONALITY_AT + i), ...MORE_PERSONALITY.map((_, i) => i)] },
  values: { name: 'Values & opinions', cards: VALUES.map((_, i) => VALUES_AT + i) },
  // A few cards are in both printed decks; mixed together, each appears once.
  both: { name: 'Everything', cards: QUESTIONS.map((_, i) => i).filter((i) => QUESTIONS.indexOf(QUESTIONS[i]) === i) },
};

function shuffle(list, random = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Who exchanges with whom this turn: a list of [a, b] pairs of player ids.
 *  `answers` maps each player to an answer card (0–5, see SCALE); `predictions` (Reputation only) maps each
 *  non-dealer to the dealer's guess of their answer. Anyone missing an answer doesn't exchange. */
function exchanges(activity, dealer, answers, predictions = {}) {
  const ids = Object.keys(answers);
  const pairs = [];
  if (activity === 'match') {
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      if (answers[ids[i]] === answers[ids[j]]) pairs.push([ids[i], ids[j]]);
    }
  } else if (activity === 'reputation') {
    for (const p of ids) if (p !== dealer && p in predictions && predictions[p] === answers[p]) pairs.push([dealer, p]);
  } else if (activity === 'shoes') {
    if (!(dealer in answers)) return [];
    for (const p of ids) if (p !== dealer && answers[p] === answers[dealer]) pairs.push([dealer, p]);
  }
  return pairs;
}

/** Make the exchanges: each player in a pair gives the other one of their own tokens, as long as
 *  both still have one. `tokens` is everyone's own tokens left; `got[a][b]` is how many of b's
 *  tokens a holds. Returns the exchanges that happened. */
function exchange(tokens, got, pairs) {
  const done = [];
  for (const [a, b] of pairs) {
    if (tokens[a] <= 0 || tokens[b] <= 0) continue;
    tokens[a] -= 1;
    tokens[b] -= 1;
    got[a][b] = (got[a][b] ?? 0) + 1;
    got[b][a] = (got[b][a] ?? 0) + 1;
    done.push([a, b]);
  }
  return done;
}

/** Every pair that has exchanged, most exchanges first. */
function friendships(got) {
  const out = [];
  const ids = Object.keys(got);
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const n = got[ids[i]][ids[j]] ?? 0;
    if (n) out.push({ a: ids[i], b: ids[j], n });
  }
  return out.sort((p, q) => q.n - p.n);
}

module.exports = { TOKENS, ACTIVITIES, STYLES, styleOf, SCALE, QUESTIONS, DECKS, shuffle, exchanges, exchange, friendships };
