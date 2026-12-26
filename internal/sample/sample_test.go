package sample

import (
	"testing"

	"noctuaplan/internal/model"
	"noctuaplan/internal/store"
)

func TestSampleIsCanonical(t *testing.T) {
	doc, err := model.Decode(data)
	if err != nil {
		t.Fatal(err)
	}
	out, err := model.Encode(doc)
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != string(data) {
		t.Errorf("the sample is not in canonical form; saving it would produce:\n%s", out)
	}
}

func TestSeedOnlyWhenEmpty(t *testing.T) {
	s, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := Seed(s); err != nil {
			t.Fatal(err)
		}
	}
	slugs, _ := s.Slugs()
	if len(slugs) != 1 || slugs[0] != "embedded-linux-bringup" {
		t.Errorf("slugs = %v", slugs)
	}
}
