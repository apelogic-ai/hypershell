# The systems this module sets the install up to provision, as the Governor's recipe names. The Governor has
# the recipes; the install lists the ones its permissions cover. This is the module's one recipe list, kept
# apart from the shared IAM and function definitions that read it.
locals {
  connection_recipes = "jira"
}
