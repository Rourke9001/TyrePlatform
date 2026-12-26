package store

import (
	"container/list"
	"sync"
)

const maxRememberedSessions = 10_000

type recordedSessionCache struct {
	mu    sync.Mutex
	limit int
	order *list.List
	byKey map[string]*list.Element
}

func newRecordedSessionCache(limit int) *recordedSessionCache {
	return &recordedSessionCache{limit: limit, order: list.New(), byKey: make(map[string]*list.Element)}
}

func (s *recordedSessionCache) has(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.byKey[key]
	if ok {
		s.order.MoveToFront(e)
	}
	return ok
}

func (s *recordedSessionCache) add(key string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e, ok := s.byKey[key]; ok {
		s.order.MoveToFront(e)
		return
	}
	s.byKey[key] = s.order.PushFront(key)
	if s.order.Len() > s.limit {
		oldest := s.order.Back()
		s.order.Remove(oldest)
		delete(s.byKey, oldest.Value.(string))
	}
}
