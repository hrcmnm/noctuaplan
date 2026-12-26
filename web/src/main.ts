import '@fontsource-variable/inter'
import { mount } from 'svelte'
import App from './components/App.svelte'
import './styles/theme.css'
import './app.css'

mount(App, { target: document.getElementById('app')! })
