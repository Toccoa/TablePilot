//go:build !smoke

package desktop

type queryPhase struct{}
type pullPhase struct{}

func queryPhaseNow() int64                  { return 0 }
func newQueryPhase(int64, bool) *queryPhase { return nil }
func (*queryPhase) worker()                 {}
func (*queryPhase) sqlStart()               {}
func (*queryPhase) sqlDone()                {}
func (*queryPhase) ready()                  {}
func (*queryPhase) delivered(string)        {}
func beginPullPhase() pullPhase             { return pullPhase{} }
func (*pullPhase) waiting()                 {}
func (*pullPhase) unblocked()               {}
func (*queryPhase) pulled(pullPhase, int)   {}
func recordPhaseYield(string, int64)        {}
