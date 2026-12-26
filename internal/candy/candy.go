package candy

import (
	"crypto/rand"
	"errors"
	"math/big"
	"strconv"
	"strings"
)

type Question struct {
	Values       [6]int `json:"values"`
	Candidates   [4]int `json:"candidates"`
	Answer       int    `json:"answer"`
	Strategy     int    `json:"strategy"`
	Prompt       string `json:"prompt"`
	Scenario     string `json:"scenario,omitempty"`
	ScenarioName string `json:"scenarioName,omitempty"`
	Version      int    `json:"version"`
}

// Version identifies the current candy prompt and rules.
const Version = 3

const (
	minFruit      = 3
	maxFruit      = 18
	minWatermelon = 2
	maxWatermelon = 10
	strategyGap   = 2

	maxCost  = maxFruit - strategyGap
	minShift = 2*minWatermelon + 2
	maxShift = 2*maxWatermelon + 2
)

// ErrExhausted indicates that every possible answer is excluded.
var ErrExhausted = errors.New("candy: all answers excluded")

func between(low, high int) int {
	n, err := rand.Int(rand.Reader, big.NewInt(int64(high-low+1)))
	if err != nil {
		panic(err)
	}
	return low + int(n.Int64())
}

// Generate constructs a question whose unique cheapest strategy is strategy (1–4).
// A previousAnswer of zero means there is no previous question.
func Generate(strategy int, previousAnswer int) Question {
	if strategy < 1 || strategy > 4 {
		panic("candy: strategy must be in 1..4")
	}
	rows, diagonals := allowedAnswers(map[int]bool{previousAnswer: true})
	if strategy <= 2 {
		return generate(strategy, rows)
	}
	return generate(strategy, diagonals)
}

// GenerateAvoiding chooses uniformly among feasible strategies, then among
// their answers for which excluded[answer] is false. A nil map excludes nothing.
func GenerateAvoiding(excluded map[int]bool) (Question, error) {
	rows, diagonals := allowedAnswers(excluded)
	if len(rows) == 0 {
		return Question{}, ErrExhausted
	}
	var q Question
	if len(diagonals) > 0 && between(0, 1) == 1 {
		q = generate(between(3, 4), diagonals)
	} else {
		q = generate(between(1, 2), rows)
	}
	if err := Validate(q); err != nil {
		return Question{}, err
	}
	return q, nil
}

func allowedAnswers(excluded map[int]bool) (rows, diagonals []int) {
	// Row maxima start at 3, diagonal sums at 6. Both can reach 16,
	// and the two watermelons plus the blocking increments add 6–22.
	for answer := minFruit + minShift; answer <= maxCost+maxShift; answer++ {
		if excluded[answer] {
			continue
		}
		rows = append(rows, answer)
		if answer >= 2*minFruit+minShift {
			diagonals = append(diagonals, answer)
		}
	}
	return rows, diagonals
}

func generate(strategy int, answers []int) Question {
	answer := answers[between(0, len(answers)-1)]
	minCost := minFruit
	if strategy >= 3 {
		minCost = 2 * minFruit
	}
	// Split the answer into a winning cost and c+f+2, keeping both feasible.
	cost := between(max(minCost, answer-maxShift), min(maxCost, answer-minShift))
	watermelons := answer - cost - 2
	c := between(max(minWatermelon, watermelons-maxWatermelon), min(maxWatermelon, watermelons-minWatermelon))
	f := watermelons - c

	var a, b, d, e int
	switch strategy {
	case 1, 2:
		// Force d and a+e above max(a,b); d alone also bounds b+d.
		a, b = cost, between(minFruit, cost)
		if between(0, 1) == 0 {
			a, b = b, a
		}
		threshold := cost + strategyGap
		d = between(threshold, maxFruit)
		e = between(max(minFruit, threshold-a), maxFruit)
		if between(0, 1) == 0 {
			a, b, d, e = b, a, e, d // Exchange flavors.
		}
		if strategy == 2 {
			a, b, d, e = d, e, a, b // Exchange shapes.
		}
	case 3, 4:
		// Both competing row maxima must exceed b+d by the required gap.
		b = between(minFruit, cost-minFruit)
		d = cost - b
		a = between(cost+strategyGap, maxFruit)
		e = between(cost+strategyGap, maxFruit)
		if strategy == 4 {
			a, b, d, e = b, a, e, d
		}
	}

	values := [6]int{a, b, c, d, e, f}
	costs := candidateTotals(values)
	s := scenarios[between(0, len(scenarios)-1)]
	return Question{
		Values:       values,
		Candidates:   costs,
		Answer:       costs[strategy-1],
		Strategy:     strategy,
		Scenario:     s.id,
		ScenarioName: s.name,
		Prompt:       s.render(values),
		Version:      Version,
	}
}

// Each plan takes one more than a blocking count from each shape.
// In order: both round flavors, both star flavors, round apple and
// star peach, or round peach and star apple.
func candidateTotals(values [6]int) [4]int {
	a, b, c, d, e, f := values[0], values[1], values[2], values[3], values[4], values[5]
	costs := [4]int{max(a, b), max(d, e), b + d, a + e}
	for i := range costs {
		costs[i] += c + f + 2
	}
	return costs
}

// Validate checks a generated question without disclosing its contents in errors.
func Validate(q Question) error {
	if q.Version != Version {
		return errors.New("candy: invalid version")
	}
	if q.Strategy < 1 || q.Strategy > len(q.Candidates) {
		return errors.New("candy: invalid strategy")
	}
	cells := parseScenario(q)
	if len(cells) != len(q.Values)+1 {
		return errors.New("candy: invalid prompt")
	}
	for i, n := range q.Values {
		low, high := minFruit, maxFruit
		if i == 2 || i == 5 {
			low, high = minWatermelon, maxWatermelon
		}
		if n < low || n > high {
			return errors.New("candy: count out of bounds")
		}
		if cells[i+1] != strconv.Itoa(n) {
			return errors.New("candy: prompt count mismatch")
		}
	}

	best, totals := solve(shapePlans(q.Values[:3]), shapePlans(q.Values[3:]))
	if q.Candidates != totals {
		return errors.New("candy: invalid candidate totals")
	}
	if q.Answer != best || totals[q.Strategy-1] != best {
		return errors.New("candy: incorrect answer or strategy")
	}
	for i, total := range totals {
		if i+1 != q.Strategy && total-best < strategyGap {
			return errors.New("candy: insufficient strategy gap")
		}
	}
	return nil
}

const (
	apple = 1 << iota
	peach
	watermelon
)

type shapePlan struct {
	count    int
	possible [4]bool // indexed by the subset of apple and peach present
}

func shapePlans(stock []int) []shapePlan {
	var possible [2*maxFruit + maxWatermelon + 1][4]bool
	// Each exact flavor subset permits every count from one of each
	// included flavor up to the entire stock of those flavors.
	for mask := 0; mask <= apple|peach|watermelon; mask++ {
		low, high := 0, 0
		for i, n := range stock {
			if mask&(1<<i) != 0 {
				low++
				high += n
			}
		}
		for count := low; count <= high; count++ {
			possible[count][mask&(apple|peach)] = true
		}
	}

	var plans []shapePlan
	for count, p := range possible[:stock[0]+stock[1]+stock[2]+1] {
		// Discard counts that can yield only watermelon, then keep the
		// cheapest count for each distinct set of possible outcomes.
		if p[0] || (count > 0 && p == possible[count-1]) {
			continue
		}
		plans = append(plans, shapePlan{count, p})
	}
	return plans
}

// solve checks the worst case for every distinct pair of shape plans.
func solve(round, star []shapePlan) (int, [4]int) {
	const unreachable = 2*(2*maxFruit+maxWatermelon) + 1
	best := unreachable
	totals := [4]int{unreachable, unreachable, unreachable, unreachable}
	for _, r := range round {
		for _, s := range star {
			// Each shape has a target flavor. Failure is possible exactly
			// when both can show only the same target flavor.
			x, y := r.possible, s.possible
			if (x[apple] && y[apple]) || (x[peach] && y[peach]) {
				continue
			}
			n := r.count + s.count
			best = min(best, n)
			// A winning plan may guarantee more than one strategy.
			if !x[apple] && !x[peach] {
				totals[0] = min(totals[0], n)
			}
			if !y[apple] && !y[peach] {
				totals[1] = min(totals[1], n)
			}
			if !x[peach] && !y[apple] {
				totals[2] = min(totals[2], n)
			}
			if !x[apple] && !y[peach] {
				totals[3] = min(totals[3], n)
			}
		}
	}
	return best, totals
}

// Judge accepts only canonical nonnegative decimal integers after trimming whitespace.
func Judge(answer int, text string) string {
	text = strings.TrimSpace(text)
	if text == "" || (len(text) > 1 && text[0] == '0') {
		return "format"
	}
	for _, ch := range text {
		if ch < '0' || ch > '9' {
			return "format"
		}
	}
	if text == strconv.Itoa(answer) {
		return "pass"
	}
	return "wrong"
}
