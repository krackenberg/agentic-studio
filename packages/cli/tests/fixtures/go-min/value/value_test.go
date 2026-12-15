package value

import "testing"

func TestDouble(t *testing.T) {
	if Double(21) != 42 {
		t.Fatal("expected twice the input")
	}
}
