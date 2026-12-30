package plugins

import _ "embed"

//go:embed sdk.js
var SDKJS []byte

//go:embed sdk.css
var SDKCSS []byte
