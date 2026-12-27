//go:build smoke

package desktop

import (
	"os"
	"sync"
	"time"
)

var phaseMeasurements = os.Getenv("TP_MIXED_PHASES") != ""
var deliveredQueryPhases sync.Map

// UTC millisecond marks with the same clock as the local WebViews. Synthetic
// smoke data only. Production has neither a trace registry nor a clock read.
type queryPhase struct {
	Enter, Registered, Worker, SQLStart, SQLDone, Ready, Delivered int64
	Pulls                                                          []pullPhase
}

type pullPhase struct {
	Enter, Waiting, Unblocked, Exit int64
	Batches                         int
}

func beginPullPhase() pullPhase { return pullPhase{Enter: queryPhaseNow()} }
func (p *pullPhase) waiting()   { p.Waiting = queryPhaseNow() }
func (p *pullPhase) unblocked() { p.Unblocked = queryPhaseNow() }

func (p *queryPhase) pulled(pull pullPhase, batches int) {
	if p != nil {
		pull.Exit = queryPhaseNow()
		pull.Batches = batches
		p.Pulls = append(p.Pulls, pull)
	}
}

func queryPhaseNow() int64 {
	if phaseMeasurements {
		return time.Now().UnixMilli()
	}
	return 0
}

func newQueryPhase(enter int64, large bool) *queryPhase {
	if enter == 0 || large {
		return nil
	}
	return &queryPhase{Enter: enter, Registered: queryPhaseNow()}
}

func (p *queryPhase) worker() {
	if p != nil {
		p.Worker = queryPhaseNow()
	}
}
func (p *queryPhase) sqlStart() {
	if p != nil {
		p.SQLStart = queryPhaseNow()
	}
}
func (p *queryPhase) sqlDone() {
	if p != nil {
		p.SQLDone = queryPhaseNow()
	}
}
func (p *queryPhase) ready() {
	if p != nil {
		p.Ready = queryPhaseNow()
	}
}
func (p *queryPhase) delivered(token string) {
	if p != nil {
		p.Delivered = p.Pulls[len(p.Pulls)-1].Exit
		deliveredQueryPhases.Store(token, *p)
	}
}

func SmokeQueryPhase(token string) (any, bool) {
	return deliveredQueryPhases.LoadAndDelete(token)
}

type phaseWait struct {
	Count  int64
	WallMS int64
}

var phaseWaits = struct {
	sync.Mutex
	values map[string]phaseWait
}{values: map[string]phaseWait{}}

func recordPhaseYield(label string, start int64) {
	if !phaseMeasurements || label == "" || start == 0 {
		return
	}
	elapsed := time.Now().UnixMilli() - start
	phaseWaits.Lock()
	wait := phaseWaits.values[label]
	wait.Count++
	wait.WallMS += elapsed
	phaseWaits.values[label] = wait
	phaseWaits.Unlock()
}
func SmokePhaseWaits() map[string]phaseWait {
	phaseWaits.Lock()
	defer phaseWaits.Unlock()
	result := make(map[string]phaseWait, len(phaseWaits.values))
	for key, value := range phaseWaits.values {
		result[key] = value
	}
	return result
}
