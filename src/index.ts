import { Plugin } from "@opencode/plugin"
import { setupRubberDuck } from "./rubber-duck"

export default Plugin.define({
  id: "opencode-rubber-duck",
  setup: setupRubberDuck,
})
