// Inspect Go syntax without loading dependencies or executing consumer code.
package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

type report struct {
	Path       string   `json:"path"`
	Violations []string `json:"violations"`
	Comments   []string `json:"comments"`
}

func importName(f *ast.File, path string) string {
	for _, imp := range f.Imports {
		actual, _ := strconv.Unquote(imp.Path.Value)
		if actual == path {
			if imp.Name != nil {
				return imp.Name.Name
			}
			return path
		}
	}
	return ""
}

// Unresolved identifiers can refer to package imports. Locals shadowing an
// imported name have a declaration object assigned by the standard Go parser.
func imported(expr ast.Expr, pkg, name string) bool {
	if pkg == "." {
		id, ok := expr.(*ast.Ident)
		return ok && id.Name == name && id.Obj == nil
	}
	sel, ok := expr.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != name {
		return false
	}
	id, ok := sel.X.(*ast.Ident)
	return ok && id.Name == pkg && id.Obj == nil
}

func public(names []*ast.Ident) bool {
	for _, name := range names {
		if name.IsExported() {
			return true
		}
	}
	return false
}

func hasEmptyAPI(n ast.Node) bool {
	found := false
	ast.Inspect(n, func(n ast.Node) bool {
		switch t := n.(type) {
		case *ast.Ident:
			found = found || (t.Name == "any" && t.Obj == nil)
		case *ast.InterfaceType:
			found = found || len(t.Methods.List) == 0
		case *ast.StructType:
			for _, f := range t.Fields.List {
				if (len(f.Names) == 0 || public(f.Names)) && hasEmptyAPI(f.Type) {
					found = true
				}
			}
			return false
		case *ast.SelectorExpr:
			return false
		}
		return !found
	})
	return found
}

func exportedEmpty(d ast.Decl) bool {
	switch decl := d.(type) {
	case *ast.FuncDecl:
		return decl.Name.IsExported() && hasEmptyAPI(decl.Type)
	case *ast.GenDecl:
		for _, spec := range decl.Specs {
			switch s := spec.(type) {
			case *ast.TypeSpec:
				if s.Name.IsExported() && (hasEmptyAPI(s.Type) || (s.TypeParams != nil && hasEmptyAPI(s.TypeParams))) {
					return true
				}
			case *ast.ValueSpec:
				if public(s.Names) && s.Type != nil && hasEmptyAPI(s.Type) {
					return true
				}
			}
		}
	}
	return false
}

func isTest(fn *ast.FuncDecl, pkg string) bool {
	suffix, ok := strings.CutPrefix(fn.Name.Name, "Test")
	if !ok || fn.Recv != nil || fn.Type.Results != nil || fn.Type.TypeParams != nil || fn.Doc == nil {
		return false
	}
	r, _ := utf8.DecodeRuneInString(suffix)
	if unicode.IsLower(r) || len(fn.Type.Params.List) != 1 {
		return false
	}
	p := fn.Type.Params.List[0]
	ptr, ok := p.Type.(*ast.StarExpr)
	return len(p.Names) <= 1 && ok && imported(ptr.X, pkg, "T")
}

func inspect(path string) (report, error) {
	out := report{Path: path, Violations: []string{}, Comments: []string{}}
	f, err := parser.ParseFile(token.NewFileSet(), path, nil, parser.ParseComments)
	if err != nil {
		return out, err
	}
	fmtPkg, testPkg := importName(f, "fmt"), importName(f, "testing")
	prints, empty := false, false
	for _, d := range f.Decls {
		if exportedEmpty(d) {
			empty = true
		}
		if fn, ok := d.(*ast.FuncDecl); ok && isTest(fn, testPkg) {
			for _, c := range fn.Doc.List {
				if strings.HasPrefix(c.Text, "//") {
					out.Comments = append(out.Comments, c.Text)
				}
			}
		}
	}
	if f.Name.Name != "main" && fmtPkg != "" {
		ast.Inspect(f, func(n ast.Node) bool {
			if call, ok := n.(*ast.CallExpr); ok && imported(call.Fun, fmtPkg, "Println") {
				prints = true
			}
			return !prints
		})
	}
	if prints {
		out.Violations = append(out.Violations, "fmt.Println in non-main package")
	}
	if empty {
		out.Violations = append(out.Violations, "any/interface{} in exported Go API")
	}
	return out, nil
}

func run() error {
	var files []string
	if err := json.NewDecoder(os.Stdin).Decode(&files); err != nil {
		return err
	}
	results := make([]report, 0, len(files))
	for _, s := range files {
		r, err := inspect(s)
		if err != nil {
			return err
		}
		results = append(results, r)
	}
	return json.NewEncoder(os.Stdout).Encode(results)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
