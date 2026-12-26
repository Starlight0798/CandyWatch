package candy

import (
	"errors"
	"strconv"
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
			if q.Strategy != strategy || q.Version != 3 || q.Scenario == "" || q.ScenarioName == "" {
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
	s := scenarios[0]
	valid := Question{
		Values: values, Candidates: [4]int{23, 20, 27, 32}, Answer: 20,
		Strategy: 2, Prompt: s.render(values), Version: Version, Scenario: s.id, ScenarioName: s.name,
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
		"old version":    func(q *Question) { q.Version = 2 },
		"scenario":       func(q *Question) { q.Scenario = "secret" },
		"scenario name":  func(q *Question) { q.ScenarioName = "secret" },
		"row label":      func(q *Question) { q.Prompt = strings.Replace(q.Prompt, "| 甲箱 |", "| 乙箱 |", 1) },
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
		q.Prompt = s.render(v)
		reject("prompt count", q)
	}
	// Keep the table, totals and selected answer consistent for bounds and gap checks.
	for _, v := range [][6]int{
		{12, 2, 4, 7, 9, 5}, {19, 9, 4, 7, 9, 5},
		{12, 9, 1, 7, 9, 5}, {12, 9, 4, 7, 9, 11},
		{9, 9, 4, 7, 9, 5}, {10, 9, 4, 7, 9, 5},
	} {
		q := valid
		q.Values, q.Prompt, q.Candidates = v, s.render(v), candidateTotals(v)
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

工厂有两箱零件，库存如下：

| 箱子 | 红色 | 蓝色 | 白色 |
|---|---|---|---|
| 甲箱 | 12 | 9 | 4 |
| 乙箱 | 7 | 9 | 5 |

你要事先写下每箱各取多少件。工人按计划从各箱任取相应数量的零件，不放回，取完之前不能查看颜色或修改计划。
为了保证总能从取出的零件中挑出一红一蓝两件，且两件来自不同的箱子，最少一共要取多少件？

仅输出一个由 ASCII 数字 0-9 组成的整数，不得有前导零，不得附加单位、标点、解释、推理过程或任何其他内容。`
	if got := scenarios[0].render(values); got != want {
		t.Errorf("prompt(%v) = %q, want %q", values, got, want)
	}
}

func TestScenarios(t *testing.T) {
	if len(scenarios) < 2 {
		t.Fatal("expected multiple scenarios")
	}
	ids, names, prompts := map[string]bool{}, map[string]bool{}, map[string]bool{}
	// Distinct counts make every transposition visible, independent of formatting.
	v := [6]int{12, 8, 4, 7, 9, 5}
	for _, s := range scenarios {
		text := s.render(v)
		if s.id == "" || s.name == "" || ids[s.id] || names[s.name] || prompts[text] {
			t.Fatalf("missing or duplicate scenario: %s", s.id)
		}
		ids[s.id], names[s.name], prompts[text] = true, true, true
		if strings.Contains(text, "糖果") || strings.Contains(text, "%") || s.pattern.NumSubexp() != len(v) {
			t.Fatalf("invalid template: %s", s.id)
		}
		q := Question{Version: Version, Scenario: s.id, ScenarioName: s.name, Values: v,
			Candidates: candidateTotals(v), Strategy: 2, Answer: 20, Prompt: text}
		if err := Validate(q); err != nil {
			t.Fatalf("%s: %v", s.id, err)
		}
		for _, n := range v {
			q.Prompt = strings.Replace(text, strconv.Itoa(n), "99", 1)
			if Validate(q) == nil {
				t.Fatalf("%s: accepted changed count %d", s.id, n)
			}
		}
		for strategy := 1; strategy <= 4; strategy++ {
			q = Generate(strategy, 0)
			q.Scenario, q.ScenarioName, q.Prompt = s.id, s.name, s.render(q.Values)
			if err := Validate(q); err != nil {
				t.Fatalf("%s strategy %d: %v", s.id, strategy, err)
			}
		}
	}
}
