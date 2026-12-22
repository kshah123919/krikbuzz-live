import { test } from 'node:test'
import assert from 'node:assert/strict'
import { teams, initialState, deliver } from '../src/cricket.js'

function play(outcomes, start = initialState(teams)) {
  return outcomes.reduce((state, value) => deliver(teams, state, value).state, start)
}
const allOut = Array(10).fill('wicket')
const dots = Array(120).fill(0)

test('two distinct elevens and immutable delivery inputs', () => {
  assert.deepEqual(teams.map(t => t.players.length), [11, 11])
  assert.equal(new Set(teams.flatMap(t => t.players)).size, 22)
  const start = initialState(teams)
  play([6], start)
  assert.deepEqual(start, initialState(teams))
})

test('extras leave legal count unchanged and a wide preserves a free hit', () => {
  const start = play(['no-ball', 'wide'])
  const score = start.innings[0]
  assert.equal(score.legalBalls, 0)
  assert.equal(score.runRate, 0)
  assert.equal(score.extras, 2)
  assert.equal(score.batting[0].balls, 1)
  assert.equal(score.bowling[0].noBalls, 1)
  assert.equal(score.bowling[0].wides, 1)
  const next = play(['wicket', 'wicket'], start).innings[0]
  assert.equal(next.wickets, 1)
  assert.equal(next.bowling[0].wickets, 1)
  assert.equal(next.striker, next.batting[2].name)
})

test('odd runs rotate strike, boundaries and run rate belong to the right players', () => {
  const s = play([1, 4, 6, 2, 'wide']).innings[0]
  assert.equal(s.striker, s.batting[1].name)
  assert.equal(s.batting[1].runs, 12)
  assert.equal(s.batting[1].fours, 1)
  assert.equal(s.batting[1].sixes, 1)
  assert.equal(s.runRate, 21)
  assert.equal(s.bowling[0].runs, 14)
})

test('six legal balls change ends and bowler exactly once', () => {
  const s = play([0, 0, 'wide', 0, 0, 0, 0, 'wide']).innings[0]
  assert.equal(s.overs, '1.0')
  assert.equal(s.bowler, s.bowling[1].name)
  assert.equal(s.striker, s.batting[1].name)
  assert.equal(play([0, 0, 0, 0, 0, 3]).innings[0].striker, s.nonStriker)
})

test('ten wickets set the target, a wide can win, next delivery starts a new cycle', () => {
  const chase = play(allOut)
  assert.equal(chase.target, 1)
  assert.equal(chase.innings[1].team, teams[1].name)
  const end = play(['wide'], chase)
  assert.equal(end.result, teams[1].name)
  assert.equal(end.status, 'complete')
  assert.deepEqual(play([4], end), play([4], initialState(teams, 2)))
})

test('twenty overs cap each innings and bowlers at four overs each', () => {
  const end = play([...dots, ...dots])
  assert.equal(end.result, 'tie')
  for (const score of end.innings) {
    assert.equal(score.overs, '20.0')
    assert.ok(score.bowling.every(b => b.legalBalls === 24))
  }
  assert.equal(play([6, ...allOut, ...allOut]).result, teams[0].name)
})
