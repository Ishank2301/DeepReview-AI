name = input()                  # Reading input from STDIN
print('Hi, %s.' % name)         # Writing output to STDOUT
def func(arr):
    avg = sum(arr)//len(arr)
    return avg + 1
arr = list(map(int,input().split()))
print(func(arr))