export const teams = [
  { name: 'Surat Comets', players: [
    'Avi Sen', 'Dev Rao', 'Om Kapur', 'Yash Kale', 'Jay Ray', 'Ravi Pal',
    'Kabir Shah', 'Arya Lal', 'Sam Das', 'Vir Soni', 'Adi Jain'
  ] },
  { name: 'Kochi Kites', players: [
    'Manu Roy', 'Arun Nair', 'Sid Paul', 'Rohan Raj', 'Neil Babu', 'Ram Dev',
    'Arjun Menon', 'Kiran Iyer', 'Hari Bose', 'Ishan Ali', 'Aman Gill'
  ] }
]

function newInnings(batting, fielding) {
  return {
    team: batting.name, runs: 0, wickets: 0, legalBalls: 0, extras: 0,
    overs: '0.0', runRate: 0, freeHit: false,
    striker: batting.players[0], nonStriker: batting.players[1], bowler: fielding.players[6],
    batting: batting.players.map(name => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false })),
    bowling: fielding.players.slice(6).map(name => ({
      name, legalBalls: 0, runs: 0, wickets: 0, wides: 0, noBalls: 0
    }))
  }
}

export function initialState(sides, cycle = 1) {
  return {
    cycle, status: 'live', target: null, result: null,
    innings: [newInnings(sides[0], sides[1])]
  }
}

const outcomes = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 3, 4, 4, 6, 'wicket', 'wide', 'no-ball']

export function randomOutcome() {
  return outcomes[Math.floor(Math.random() * outcomes.length)]
}

function swap(score) {
  const previous = score.striker
  score.striker = score.nonStriker
  score.nonStriker = previous
}

export function deliver(sides, previous, outcome) {
  if (!outcomes.includes(outcome)) throw new Error('Unknown outcome')
  const state = previous.status === 'complete'
    ? initialState(sides, previous.cycle + 1)
    : structuredClone(previous)
  const score = state.innings.at(-1)
  const { striker, nonStriker, bowler, freeHit } = score
  const batter = score.batting.find(player => player.name === striker)
  const bowlerStats = score.bowling.find(player => player.name === bowler)
  const over = Math.floor(score.legalBalls / 6) + 1

  // The only simulated dismissal is bowled. On a free hit it becomes a dot.
  if (freeHit && outcome === 'wicket') outcome = 0
  const legal = outcome !== 'wide' && outcome !== 'no-ball'
  const wicket = outcome === 'wicket'
  const batRuns = typeof outcome === 'number' ? outcome : 0
  const runs = legal ? batRuns : 1
  score.runs += runs
  bowlerStats.runs += runs
  if (outcome !== 'wide') batter.balls++
  if (!legal) {
    score.extras++
    if (outcome === 'wide') bowlerStats.wides++
    else {
      bowlerStats.noBalls++
      score.freeHit = true
    }
  } else {
    score.freeHit = false
    score.legalBalls++
    bowlerStats.legalBalls++
    batter.runs += batRuns
    if (batRuns === 4) batter.fours++
    if (batRuns === 6) batter.sixes++
    if (wicket) {
      batter.out = true
      bowlerStats.wickets++
      score.wickets++
      score.striker = score.batting[score.wickets + 1]?.name ?? null
    }
    if (batRuns % 2) swap(score)
  }

  const balls = score.legalBalls
  score.overs = Math.floor(balls / 6) + '.' + balls % 6
  score.runRate = balls ? Number((score.runs * 6 / balls).toFixed(2)) : 0
  const ball = {
    cycle: state.cycle, innings: state.innings.length, over, striker, nonStriker, bowler,
    outcome: String(outcome), legal, wicket, freeHit, runs, batRuns,
    total: score.runs, wickets: score.wickets, overs: score.overs, runRate: score.runRate
  }

  const chased = state.target !== null && score.runs >= state.target
  if (chased || balls === 120 || score.wickets === 10) {
    if (state.target === null) {
      state.target = score.runs + 1
      state.innings.push(newInnings(sides[1], sides[0]))
    } else {
      state.status = 'complete'
      state.result = chased ? sides[1].name : score.runs === state.target - 1 ? 'tie' : sides[0].name
    }
  } else if (legal && balls % 6 === 0) {
    swap(score)
    score.bowler = score.bowling[over % 5].name
  }
  return { ball, state }
}
