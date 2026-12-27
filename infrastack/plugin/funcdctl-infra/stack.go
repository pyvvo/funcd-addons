package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"

	"github.com/pyvvo/funcd-addons/internal/pluginkit"
)

const (
	// The alias under which an InfraStack binds its Job (funcd ADR-0358).
	stackJobAlias = "stack"
	sensitive     = "(sensitive)"
	noRun         = "(no run kept)"
)

// infraStack is an InfraStack as funcdctl get prints it: the parts outputs and approve read.
type infraStack struct {
	Spec struct {
		Bindings struct {
			Job []struct {
				Alias string `json:"alias"`
				Job   string `json:"job"`
			} `json:"job"`
		} `json:"bindings"`
	} `json:"spec"`
	Status struct {
		Conditions []struct {
			Type    string `json:"type"`
			Reason  string `json:"reason"`
			Message string `json:"message"`
		} `json:"conditions"`
	} `json:"status"`
}

// stackJob is the Job that the stack binds as stack, which runs its module.
func stackJob(st infraStack, stack, namespace string) (string, error) {
	for _, b := range st.Spec.Bindings.Job {
		if b.Alias == stackJobAlias && b.Job != "" {
			return b.Job, nil
		}
	}
	return "", fmt.Errorf("the InfraStack %s/%s binds no Job as %s", namespace, stack, stackJobAlias)
}

// outputs prints the stack's outputs as funcd ADR-0356's Contracts write them: a NAME VALUE table, the plain outputs
// with their values, then each sensitive one as (sensitive); or with -o json, {"outputs": {...}, "sensitive": [...]},
// a plain output whose run is gone as null.
func outputs(env *pluginkit.Env, in outputsInput) error {
	plain, secret, err := stackOutputs(env.Funcdctl, in.Stack, in.Namespace)
	if err != nil {
		return err
	}
	if in.Output.JSON() {
		return pluginkit.JSON(env.Out, struct {
			Outputs   map[string]*string `json:"outputs"`
			Sensitive []string           `json:"sensitive"`
		}{plain, secret})
	}
	rows := [][]string{{"NAME", "VALUE"}}
	for _, name := range sortedKeys(plain) {
		value := noRun
		if v := plain[name]; v != nil {
			value = *v
		}
		rows = append(rows, []string{name, value})
	}
	for _, name := range secret {
		rows = append(rows, []string{name, sensitive})
	}
	return pluginkit.Table(env.Out, rows)
}

// stackOutputs are the outputs that the contract of the stack's Job names: each plain one with its value in the Job's
// newest succeeded apply, nil once job.retention removed that run, and the names of the sensitive ones, whose value only
// the workloads that bind their Store read (funcd ADR-0379 Decision 12).
func stackOutputs(ctl *pluginkit.Funcdctl, stack, namespace string) (map[string]*string, []string, error) {
	var st infraStack
	if err := ctl.Get(&st, "infrastack", stack, namespace); err != nil {
		return nil, nil, err
	}
	jobName, err := stackJob(st, stack, namespace)
	if err != nil {
		return nil, nil, err
	}
	var job struct {
		Status struct {
			Contract struct {
				Output struct {
					Properties struct {
						Outputs struct {
							Properties map[string]struct {
								Type any `json:"type"`
							} `json:"properties"`
						} `json:"outputs"`
					} `json:"properties"`
				} `json:"output"`
			} `json:"contract"`
		} `json:"status"`
	}
	if err := ctl.Get(&job, "job", jobName, namespace); err != nil {
		return nil, nil, err
	}
	applied, err := lastApply(ctl, jobName, namespace)
	if err != nil {
		return nil, nil, err
	}
	plain, secret := map[string]*string{}, []string{}
	named := job.Status.Contract.Output.Properties.Outputs.Properties
	for _, name := range sortedKeys(named) {
		if named[name].Type == "null" {
			secret = append(secret, name)
			continue
		}
		plain[name] = nil
	}
	// A contract written by hand may name no output, or not each one: the run's answer names them too.
	for name, raw := range applied {
		var text string
		if json.Unmarshal(raw, &text) != nil {
			var line bytes.Buffer // funcdctl prints JSON over several lines
			if err := json.Compact(&line, raw); err != nil {
				return nil, nil, fmt.Errorf("the output %s: %w", name, err)
			}
			text = line.String()
		}
		plain[name] = &text
	}
	return plain, secret, nil
}

// lastApply is what the Job's newest succeeded apply answered under outputs, nil when no such run is kept. A run with no
// action applies, and a plan run, such as a drift check, answers no output.
func lastApply(ctl *pluginkit.Funcdctl, job, namespace string) (map[string]json.RawMessage, error) {
	var runs []struct {
		Spec struct {
			Input struct {
				Action string `json:"action"`
			} `json:"input"`
		} `json:"spec"`
		Status struct {
			Result struct {
				Outputs map[string]json.RawMessage `json:"outputs"`
			} `json:"result"`
		} `json:"status"`
	}
	if err := ctl.JSON(&runs, "job", "runs", job, "-n", namespace, "--phase", "Succeeded", "-o", "json"); err != nil {
		return nil, err
	}
	for _, r := range runs { // newest first
		if a := r.Spec.Input.Action; a == "" || a == "apply" {
			return r.Status.Result.Outputs, nil
		}
	}
	return nil, nil
}

var runWord = regexp.MustCompile(`[a-z0-9-]+`)

// awaitedRun is the run that the stack waits on. While it waits for an approval, the reconciler names that run in
// the stack's Ready condition, so the stack itself says which of its Job's runs to approve, whatever other run awaits
// one.
func awaitedRun(ctl *pluginkit.Funcdctl, stack, namespace string) (string, error) {
	var st infraStack
	if err := ctl.Get(&st, "infrastack", stack, namespace); err != nil {
		return "", err
	}
	reason, message := "", ""
	for _, c := range st.Status.Conditions {
		if c.Type == "Ready" {
			reason, message = c.Reason, c.Message
			break
		}
	}
	if reason != "AwaitingApproval" {
		said := fmt.Sprintf("the InfraStack %s/%s awaits no approval", namespace, stack)
		if message != "" {
			said += ": " + message
		}
		return "", errors.New(said)
	}
	jobName, err := stackJob(st, stack, namespace)
	if err != nil {
		return "", err
	}
	var runs []struct {
		Metadata struct {
			Name string `json:"name"`
		} `json:"metadata"`
	}
	if err := ctl.JSON(&runs, "job", "runs", jobName, "-n", namespace, "--phase", "AwaitingApproval", "-o", "json"); err != nil {
		return "", err
	}
	words := runWord.FindAllString(message, -1)
	var named []string
	for _, r := range runs {
		if slices.Contains(words, r.Metadata.Name) {
			named = append(named, r.Metadata.Name)
		}
	}
	if len(named) != 1 {
		return "", fmt.Errorf("the InfraStack %s/%s names no run that awaits approval: %s", namespace, stack, message)
	}
	return named[0], nil
}

// approve approves the run that the stack waits on through funcdctl job approve, which shows the run's plan and asks
// to confirm on the terminal it inherits, so that a person approves exactly the change the stack would make.
func approve(env *pluginkit.Env, in approveInput) error {
	run, err := awaitedRun(env.Funcdctl, in.Stack, in.Namespace)
	if err != nil {
		return err
	}
	return env.Funcdctl.Interactive("job", "approve", run, "-n", in.Namespace)
}
