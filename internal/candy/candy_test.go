package candy

import (
	"errors"
	"strings"
	"testing"
)

func TestJudge(t *testing.T) {
	for _, tc := range []struct {
		answer int
		text   string
		want   string
	}{
		{31, "31", "pass"},
		{31, "\u3000\t31\r\n", "pass"},
		{0, "0", "pass"},
		{31, "0", "wrong"},
		{31, " 32 ", "wrong"},
		{31, "123456789012345678901234567890", "wrong"},
		{31, "", "format"},
		{31, " \t", "format"},
		{31, "031", "format"},
		{0, "00", "format"},
		{31, "+31", "format"},
		{31, "-31", "format"},
		{31, "3 1", "format"},
		{31, "31\n31", "format"},
		{31, "３１", "format"},
		{31, "31颗", "format"},
		{31, "31.0", "format"},
	} {
		if got := Judge(tc.answer, tc.text); got != tc.want {
			t.Errorf("Judge(%d, %q) = %q, want %q", tc.answer, tc.text, got, tc.want)
		}
	}
}

// Mark every (round, star) plan for which at least one flavor assignment fails.
func losingPlans(values [6]int) [][]bool {
	plans := make([][]bool, values[0]+values[1]+values[2]+1)
	for r := range plans {
		plans[r] = make([]bool, values[3]+values[4]+values[5]+1)
	}
	for a := 0; a <= values[0]; a++ {
		for b := 0; b <= values[1]; b++ {
			for d := 0; d <= values[3]; d++ {
				for e := 0; e <= values[4]; e++ {
					if (a > 0 && e > 0) || (b > 0 && d > 0) {
						continue
					}
					for c := 0; c <= values[2]; c++ {
						for f := 0; f <= values[5]; f++ {
							plans[a+b+c][d+e+f] = true
						}
					}
				}
			}
		}
	}
	return plans
}

func exhaustiveAnswer(losing [][]bool) int {
	best := len(losing) + len(losing[0])
	for r, row := range losing {
		for s, canFail := range row {
			if !canFail {
				best = min(best, r+s)
			}
		}
	}
	return best
}

func TestGenerate(t *testing.T) {
	for strategy := 1; strategy <= 4; strategy++ {
		previous := 0
		for range 100 {
			q := Generate(strategy, previous)
			if err := Validate(q); err != nil {
				t.Fatal(err)
			}
			v := q.Values
			for i, n := range v {
				low, high := 3, 18
				if i == 2 || i == 5 {
					low, high = 2, 10
				}
				if n < low || n > high {
					t.Fatalf("values[%d] out of range: %v", i, v)
				}
			}
			if q.Strategy != strategy || q.Version != 2 || q.Prompt != prompt(v) {
				t.Fatalf("inconsistent question for strategy %d: %+v", strategy, q)
			}
			base := v[2] + v[5] + 2
			want := [4]int{base + max(v[0], v[1]), base + max(v[3], v[4]), base + v[1] + v[3], base + v[0] + v[4]}
			if q.Candidates != want || q.Answer != want[strategy-1] || q.Answer == previous {
				t.Fatalf("strategy %d, previous %d, want candidates %v, got %+v", strategy, previous, want, q)
			}
			for i, cost := range q.Candidates {
				if i+1 != strategy && cost-q.Answer < 2 {
					t.Fatalf("insufficient strategy gap: %+v", q)
				}
			}
			if optimal := exhaustiveAnswer(losingPlans(v)); q.Answer != optimal {
				t.Fatalf("values %v: answer %d, exhaustive minimum %d", v, q.Answer, optimal)
			}
			previous = q.Answer
		}
	}
}

func TestGenerateAvoiding(t *testing.T) {
	for _, excluded := range []map[int]bool{nil, {8: true, 12: true, 24: true, 38: true, 39: true}} {
		q, err := GenerateAvoiding(excluded)
		if err != nil {
			t.Fatal(err)
		}
		if excluded[q.Answer] || q.Answer < 9 || q.Answer > 38 {
			t.Fatalf("excluded %v, got %+v", excluded, q)
		}
	}

	excluded := make(map[int]bool)
	for answer := 9; answer <= 38; answer++ {
		excluded[answer] = true
	}
	if _, err := GenerateAvoiding(excluded); !errors.Is(err, ErrExhausted) {
		t.Fatalf("all answers excluded: got %v, want ErrExhausted", err)
	}

	// Leave each possible answer as the only choice, including row-only 9–11.
	for answer := 9; answer <= 38; answer++ {
		excluded[answer] = false
		q, err := GenerateAvoiding(excluded)
		if err != nil {
			t.Fatalf("only %d allowed: %v", answer, err)
		}
		if q.Answer != answer || exhaustiveAnswer(losingPlans(q.Values)) != answer {
			t.Fatalf("only %d allowed, got %+v", answer, q)
		}
		if q.Strategy < 1 || q.Strategy > 4 || (answer < 12 && q.Strategy > 2) {
			t.Fatalf("invalid strategy for %d: %+v", answer, q)
		}
		excluded[answer] = true
	}
}

func TestFullGrid(t *testing.T) {
	// Reuse the support enumeration for each shape across all its partners.
	type shape struct {
		a, p, w int
		plans   []shapePlan
	}
	var shapes []shape
	for a := minFruit; a <= maxFruit; a++ {
		for p := minFruit; p <= maxFruit; p++ {
			for w := minWatermelon; w <= maxWatermelon; w++ {
				shapes = append(shapes, shape{a, p, w, shapePlans([]int{a, p, w})})
			}
		}
	}
	checked := 0
	for _, r := range shapes {
		for _, s := range shapes {
			v := [6]int{r.a, r.p, r.w, s.a, s.p, s.w}
			costs := candidateTotals(v)
			best, totals := solve(r.plans, s.plans)
			if best != min(costs[0], costs[1], costs[2], costs[3]) || totals != costs {
				t.Fatalf("values %v: formula %v, independent minimum %d, totals %v", v, costs, best, totals)
			}
			checked++
		}
	}
	if checked != 5_308_416 {
		t.Fatalf("checked %d combinations", checked)
	}
}

func TestValidate(t *testing.T) {
	values := [6]int{12, 9, 4, 7, 9, 5}
	valid := Question{
		Values: values, Candidates: [4]int{23, 20, 27, 32}, Answer: 20,
		Strategy: 2, Prompt: prompt(values), Version: 2,
	}
	if err := Validate(valid); err != nil {
		t.Fatal(err)
	}
	reject := func(name string, q Question) {
		t.Helper()
		err := Validate(q)
		if err == nil {
			t.Errorf("%s: accepted invalid question", name)
		} else if strings.ContainsAny(err.Error(), "0123456789|糖") || strings.Contains(err.Error(), "secret") {
			t.Errorf("%s: error disclosed question data", name)
		}
	}
	for name, mutate := range map[string]func(*Question){
		"version":        func(q *Question) { q.Version = 1 },
		"strategy low":   func(q *Question) { q.Strategy = 0 },
		"strategy high":  func(q *Question) { q.Strategy = 5 },
		"wrong strategy": func(q *Question) { q.Strategy = 1 },
		"wrong answer":   func(q *Question) { q.Answer++ },
		"nonminimum":     func(q *Question) { q.Strategy, q.Answer = 1, 23 },
		"extra content":  func(q *Question) { q.Prompt += "secret" },
		"leading zero":   func(q *Question) { q.Prompt = strings.Replace(q.Prompt, "12", "012", 1) },
		"non-ASCII":      func(q *Question) { q.Prompt = strings.Replace(q.Prompt, "12", "１２", 1) },
		"row label":      func(q *Question) { q.Prompt = strings.Replace(q.Prompt, "| 圆形 |", "| 五角星形 |", 1) },
	} {
		q := valid
		mutate(&q)
		reject(name, q)
	}
	for i := range valid.Candidates {
		q := valid
		q.Candidates[i]++
		reject("candidate", q)
	}
	for i := range values {
		q, v := valid, values
		v[i]++
		q.Prompt = prompt(v)
		reject("prompt count", q)
	}
	// Keep the table, totals and selected answer consistent for bounds and gap checks.
	for _, v := range [][6]int{
		{12, 2, 4, 7, 9, 5}, {19, 9, 4, 7, 9, 5},
		{12, 9, 1, 7, 9, 5}, {12, 9, 4, 7, 9, 11},
		{9, 9, 4, 7, 9, 5}, {10, 9, 4, 7, 9, 5},
	} {
		q := valid
		q.Values, q.Prompt, q.Candidates = v, prompt(v), candidateTotals(v)
		q.Answer = q.Candidates[q.Strategy-1]
		reject("bounds or gap", q)
	}
}

func TestSample(t *testing.T) {
	values := [6]int{12, 9, 4, 7, 9, 5}
	losing := losingPlans(values)
	if losing[5][15] {
		t.Error("5 round and 15 star candies must guarantee a pair")
	}
	if got := exhaustiveAnswer(losing); got != 20 {
		t.Errorf("exhaustive minimum for %v = %d, want 20", values, got)
	}
	const want = `不允许调用工具和联网。

一个不透明的袋子里装有下表所列的糖果。你可以凭手感分辨形状，每次都能自由选择摸出圆形或五角星形的糖果。摸之前必须分别确定要摸出的圆形糖果数量和五角星形糖果数量。摸出的糖果不放回，全部摸完前无法知道口味，也不能更改计划。

| | 苹果味 | 桃子味 | 西瓜味 |
|---|---|---|---|
| 圆形 | 12 | 9 | 4 |
| 五角星形 | 7 | 9 | 5 |

最少一共要摸出多少颗糖果，才能保证无论摸到哪些糖果，都至少有以下两种配对中的一种：圆形苹果味和五角星形桃子味，或圆形桃子味和五角星形苹果味？

仅输出一个由 ASCII 数字 0-9 组成的整数，不得有前导零，不得附加单位、标点、解释、推理过程或任何其他内容。`
	if got := prompt(values); got != want {
		t.Errorf("prompt(%v) = %q, want %q", values, got, want)
	}
}
