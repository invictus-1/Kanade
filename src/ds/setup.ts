// The design system bundle is a classic script that reads React from window.
// This module must be imported before ./bundle.js.
import * as React from "react";
import * as ReactDOM from "react-dom";

const w = window as unknown as Record<string, unknown>;
w.React = React;
w.ReactDOM = ReactDOM;
