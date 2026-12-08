// Klora: each superset of a list gets its own rack colour, so two supersets side by side never
// read as one. A superset is a run of adjacent items sharing an `sg` id (the same rule as
// history.js supersetUnits); a lone item carrying a stray id is no superset. Groups are numbered
// in the order they first appear: the first is A and rack tier 0, the second B and tier 1, and so
// on, the tier wrapping after six (klora.css .ssg[data-ss="0..5"]).

const TIERS = 6

/** The letter of group `k` (0-based): A..Z, then AA, AB… so a 27th superset still has a name. */
export function supersetLetter(k) {
  let n = Math.max(0, Math.floor(k)), s = ''
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1 } while (n >= 0)
  return s
}

/**
 * The supersets of `items` (routine exercises or session entries, anything with an `sg`):
 *   groups  [{ k, tier, letter, indices }] in list order
 *   at(i)   the group item i belongs to, with its place in the round ({ ...group, pos: 1.. }),
 *           or null when it is in no superset
 */
export function supersetColors(items) {
  const list = Array.isArray(items) ? items : []
  const groups = []
  const byIndex = new Array(list.length).fill(null)
  let run = null
  list.forEach((e, i) => {
    const sg = e?.sg
    if (sg && run && list[i - 1]?.sg === sg) run.push(i)
    else {
      if (run && run.length > 1) groups.push(run)
      run = sg ? [i] : null
    }
  })
  if (run && run.length > 1) groups.push(run)
  const out = groups.map((indices, k) => ({ k, tier: k % TIERS, letter: supersetLetter(k), indices }))
  for (const g of out) g.indices.forEach((idx, n) => { byIndex[idx] = { ...g, pos: n + 1 } })
  return { groups: out, at: i => byIndex[i] || null }
}
