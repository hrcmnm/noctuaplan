// Package sample holds the sample project used in development and tests.
package sample

import (
	_ "embed"

	"noctuaplan/internal/model"
	"noctuaplan/internal/store"
)

//go:embed sample-project.yaml
var data []byte

// Seed creates the sample project if the store has no projects at all.
func Seed(s *store.Store) error {
	slugs, err := s.Slugs()
	if err != nil || len(slugs) > 0 {
		return err
	}
	doc, err := model.Decode(data)
	if err != nil {
		return err
	}
	_, _, err = s.Create(doc)
	return err
}
